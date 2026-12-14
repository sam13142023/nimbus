import { Hono } from "hono";
import { hashToken, randomToken, requireUser, userFromRow, type AppEnv } from "./auth.ts";
import { quotaMessage, reserveSlot, toDto, type ImageRow } from "./images.ts";

/** Every key starts with this, so people (and secret scanners) can recognise a Nimbus key. */
const KEY_PREFIX = "nmb_";
/** How much of the key is stored in clear and shown in the list, e.g. "nmb_AbCd1234". */
const SHOWN_PREFIX_LENGTH = KEY_PREFIX.length + 8;
const MAX_KEYS_PER_USER = 20;
const MAX_NAME_LENGTH = 60;
/** Cloudflare Images accepts files up to 10 MB. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;

interface KeyRow {
	id: string;
	name: string;
	prefix: string;
	created_at: number;
	last_used_at: number | null;
}

const keyDto = (row: KeyRow) => ({
	id: row.id,
	name: row.name,
	prefix: row.prefix,
	createdAt: row.created_at,
	lastUsedAt: row.last_used_at,
});

// ---------- /api/keys: manage your keys (signed-in browser session) ----------

export const keys = new Hono<AppEnv>();
keys.use("*", requireUser);

keys.get("/", async (c) => {
	const { results } = await c.env.DB.prepare(
		`SELECT id, name, prefix, created_at, last_used_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC`,
	)
		.bind(c.get("user").id)
		.all<KeyRow>();
	return c.json({ keys: results.map(keyDto) });
});

keys.post("/", async (c) => {
	const user = c.get("user");
	const body = await c.req.json<{ name?: unknown }>().catch(() => ({}) as { name?: unknown });
	const name = (typeof body.name === "string" ? body.name.trim() : "").slice(0, MAX_NAME_LENGTH) || "API key";

	const key = KEY_PREFIX + randomToken(32);
	const row: KeyRow = { id: randomToken(12), name, prefix: key.slice(0, SHOWN_PREFIX_LENGTH), created_at: Date.now(), last_used_at: null };

	// Insert only while the user is under the key limit, in one statement.
	const result = await c.env.DB.prepare(
		`INSERT INTO api_keys (id, user_id, name, prefix, key_hash, created_at)
		 SELECT ?1, ?2, ?3, ?4, ?5, ?6
		  WHERE (SELECT COUNT(*) FROM api_keys WHERE user_id = ?2) < ?7`,
	)
		.bind(row.id, user.id, row.name, row.prefix, await hashToken(key), row.created_at, MAX_KEYS_PER_USER)
		.run();
	if (!result.meta.changes) {
		return c.json({ error: `You can have up to ${MAX_KEYS_PER_USER} API keys. Revoke one you no longer use first.` }, 403);
	}
	// The only time the key itself leaves the server.
	return c.json({ ...keyDto(row), key }, 201);
});

keys.delete("/:id", async (c) => {
	const result = await c.env.DB.prepare(`DELETE FROM api_keys WHERE id = ? AND user_id = ?`).bind(c.req.param("id"), c.get("user").id).run();
	if (!result.meta.changes) return c.json({ error: "API key not found" }, 404);
	return c.json({ ok: true });
});

// ---------- /api/v1: uploads from other apps, authenticated with an API key ----------

export const v1 = new Hono<AppEnv>();

/** The key from `Authorization: Bearer <key>` or `X-API-Key: <key>`. */
function readKey(authorization: string | undefined, apiKeyHeader: string | undefined): string | null {
	const bearer = authorization?.match(/^Bearer\s+(\S+)\s*$/i)?.[1];
	const key = bearer ?? apiKeyHeader?.trim();
	return key || null;
}

/**
 * Whether the bytes look like a format Cloudflare Images accepts: JPEG, PNG, GIF, WebP, SVG,
 * or an ISO media file such as HEIC or AVIF. Rejecting anything else here gives tools a clear
 * error before a quota slot is used.
 */
function looksLikeImage(bytes: ArrayBuffer): boolean {
	const b = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024));
	const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
	if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true; // JPEG
	if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return true;
	if (ascii(0, 4) === "GIF8") return true;
	if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return true;
	if (ascii(4, 8) === "ftyp") return true; // HEIC, HEIF, AVIF
	return /<svg[\s>]/i.test(new TextDecoder().decode(b)); // SVG
}

/**
 * POST /api/v1/upload
 * Body: multipart/form-data with the image in a field named "file" (any file field works),
 *       or the raw image bytes with an image/* or application/octet-stream content type
 *       (then pass ?filename=... to keep a name).
 * Returns JSON with url, shareUrl, thumbUrl and markdown; with ?format=url, just the URL as text.
 */
v1.post("/upload", async (c) => {
	const key = readKey(c.req.header("authorization"), c.req.header("x-api-key"));
	if (!key) return c.json({ error: "Missing API key. Send it as the header Authorization: Bearer <key>." }, 401);

	const owner = await c.env.DB.prepare(
		`SELECT k.id AS key_id, u.id, u.email, u.name, u.groups
		   FROM api_keys k JOIN users u ON u.id = k.user_id
		  WHERE k.key_hash = ?`,
	)
		.bind(await hashToken(key))
		.first<{ key_id: string; id: string; email: string | null; name: string | null; groups: string }>();
	if (!owner) return c.json({ error: "Invalid or revoked API key." }, 401);
	const user = userFromRow(c.env, owner);
	if (!user) return c.json({ error: "This account is no longer in a group that may use Nimbus." }, 403);

	if (Number(c.req.header("content-length") ?? 0) > MAX_FILE_BYTES + 64 * 1024) {
		return c.json({ error: "The file is larger than 10 MB." }, 413);
	}

	// Read the image from a multipart form or from the raw body.
	const contentType = (c.req.header("content-type") ?? "").toLowerCase();
	let bytes: ArrayBuffer;
	let filename: string | null;
	if (contentType.startsWith("multipart/form-data")) {
		const form = await c.req.formData().catch(() => null);
		const named = form?.get("file");
		const file = named instanceof File ? named : [...(form?.values() ?? [])].find((v): v is File => v instanceof File);
		if (!file) return c.json({ error: 'No file found. Send the image in a multipart field named "file".' }, 400);
		bytes = await file.arrayBuffer();
		filename = file.name || null;
	} else if (contentType.startsWith("image/") || contentType.startsWith("application/octet-stream")) {
		bytes = await c.req.arrayBuffer();
		filename = c.req.query("filename") || null;
	} else {
		return c.json({ error: "Send the image as multipart/form-data, or as the raw request body." }, 415);
	}
	if (!bytes.byteLength) return c.json({ error: "The file is empty." }, 400);
	if (bytes.byteLength > MAX_FILE_BYTES) return c.json({ error: "The file is larger than 10 MB." }, 413);
	if (!looksLikeImage(bytes)) return c.json({ error: "That file isn't a supported image (JPEG, PNG, GIF, WebP, SVG, HEIC or AVIF)." }, 415);
	filename = filename?.slice(0, 255) ?? null;

	// Reserve the quota slot first, under a placeholder ID, so a crash mid-upload leaves a pending
	// row that the cron job settles. The image itself gets an ID from Cloudflare Images: images
	// stored under a custom ID can never be made private.
	const placeholder = `upload-${crypto.randomUUID()}`;
	if (!(await reserveSlot(c.env, user, placeholder, filename))) return c.json({ error: quotaMessage(user) }, 403);
	let id: string;
	try {
		({ id } = await c.env.IMAGES.hosted.upload(bytes, { filename: filename ?? undefined, creator: user.id, metadata: { app: "nimbus", userId: user.id } }));
	} catch (err) {
		console.error("api upload failed", err);
		await c.env.DB.prepare(`DELETE FROM images WHERE id = ?`).bind(placeholder).run();
		return c.json({ error: "Cloudflare Images couldn't store this file. It may be damaged or in a format Images does not support." }, 400);
	}

	const now = Date.now();
	const [, , fresh] = await c.env.DB.batch([
		c.env.DB.prepare(`UPDATE images SET id = ?, status = 'ready', uploaded_at = ? WHERE id = ?`).bind(id, now, placeholder),
		c.env.DB.prepare(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`).bind(now, owner.key_id),
		c.env.DB.prepare(`SELECT * FROM images WHERE id = ?`).bind(id),
	]);
	const origin = new URL(c.req.url).origin;
	const dto = toDto(c.env, origin, fresh.results[0] as ImageRow);
	// Delivery URLs are relative only in local development; tools need absolute ones.
	const url = new URL(dto.url, origin).toString();
	const thumbUrl = new URL(dto.thumbUrl, origin).toString();

	if (c.req.query("format") === "url") return c.text(`${url}\n`);
	const alt = (filename ?? "image").replace(/[[\]]/g, "");
	return c.json({ ...dto, url, thumbUrl, markdown: `![${alt}](${url})` });
});
