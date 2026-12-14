import { Hono } from "hono";
import { requireUser, type AppEnv, type SessionUser } from "./auth.ts";

/** Direct upload links stay valid this long; pending rows older than this get reconciled. */
const UPLOAD_LINK_TTL_SECONDS = 30 * 60;
const PAGE_SIZE = 60;

export interface ImageRow {
	id: string;
	slug: string;
	user_id: string;
	filename: string | null;
	status: "pending" | "ready";
	created_at: number;
	uploaded_at: number | null;
	/** 1 when the image requires signed URLs in Cloudflare Images. */
	private: number;
	owner_email?: string | null;
}

export function deliveryUrl(env: Env, id: string, variant: string): string {
	// Local development: the Images mock has no delivery domain, so stream bytes through the Worker.
	if (env.IMAGE_DELIVERY_BASE === "local") return `/api/dev-image/${encodeURIComponent(id)}`;
	return `${(env.IMAGE_DELIVERY_BASE as string).replace(/\/$/, "")}/${encodeURIComponent(id)}/${variant}`;
}

/**
 * A delivery URL that works for a private image: signed by Cloudflare Images, valid for ttl seconds.
 * Local development streams through the Worker instead, behind the session check.
 */
export async function signedDeliveryUrl(env: Env, id: string, variant: string, ttl: number): Promise<string> {
	if (env.IMAGE_DELIVERY_BASE === "local") return deliveryUrl(env, id, variant);
	return env.IMAGES.hosted.image(id).signedUrl({ variant, expiresIn: Math.max(1, Math.floor(ttl)) });
}

export function toDto(env: Env, origin: string, row: ImageRow) {
	const isPrivate = !!row.private;
	// A private image's URLs go through the Worker, which checks who is asking and then redirects
	// to a freshly signed URL. Signing them all here would cost a call to Images per image listed.
	const view = (size: "full" | "thumb") => `/api/images/${encodeURIComponent(row.id)}/view/${size}`;
	return {
		id: row.id,
		slug: row.slug,
		filename: row.filename,
		createdAt: row.uploaded_at ?? row.created_at,
		private: isPrivate,
		url: isPrivate ? view("full") : deliveryUrl(env, row.id, env.FULL_VARIANT as string),
		thumbUrl: isPrivate ? view("thumb") : deliveryUrl(env, row.id, env.THUMB_VARIANT as string),
		// Private images have no lasting public link, only the expiring links made for them.
		shareUrl: isPrivate ? null : `${origin}/i/${row.slug}`,
		ownerEmail: row.owner_email ?? undefined,
	};
}

function newSlug(): string {
	const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	const bytes = crypto.getRandomValues(new Uint8Array(10));
	return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}

/**
 * Reserve a quota slot: insert a pending row only if the user is under their limit, in one statement
 * so parallel uploads can't overshoot. False when the user is at their limit.
 */
export async function reserveSlot(env: Env, user: SessionUser, id: string, filename: string | null): Promise<boolean> {
	const result = await env.DB.prepare(
		`INSERT INTO images (id, slug, user_id, filename, status, created_at)
		 SELECT ?1, ?2, ?3, ?4, 'pending', ?5
		  WHERE ?6 IS NULL OR (SELECT COUNT(*) FROM images WHERE user_id = ?3) < ?6`,
	)
		.bind(id, newSlug(), user.id, filename, Date.now(), user.tier.maxImages)
		.run();
	return result.meta.changes > 0;
}

export function quotaMessage(user: SessionUser): string {
	return `You've reached your limit of ${user.tier.maxImages} images. Delete some to upload more.`;
}

async function usage(env: Env, user: SessionUser) {
	const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM images WHERE user_id = ?`).bind(user.id).first<{ n: number }>();
	return { used: row?.n ?? 0, max: user.tier.maxImages };
}

/**
 * Settle a pending upload against what Images actually holds:
 * uploaded -> mark ready; never uploaded -> remove the draft and the row.
 */
async function reconcile(env: Env, row: ImageRow): Promise<"ready" | "pending" | "gone"> {
	const details = await env.IMAGES.hosted.image(row.id).details();
	const expired = Date.now() - row.created_at > UPLOAD_LINK_TTL_SECONDS * 1000;
	if (details && !details.draft) {
		await env.DB.prepare(`UPDATE images SET status = 'ready', uploaded_at = ?, filename = COALESCE(filename, ?) WHERE id = ?`)
			.bind(details.uploaded ? Date.parse(details.uploaded) || Date.now() : Date.now(), details.filename ?? null, row.id)
			.run();
		return "ready";
	}
	if (!details || expired) {
		if (details) await env.IMAGES.hosted.image(row.id).delete();
		await env.DB.prepare(`DELETE FROM images WHERE id = ?`).bind(row.id).run();
		return "gone";
	}
	return "pending";
}

export const api = new Hono<AppEnv>();
api.use("*", requireUser);

api.get("/me", async (c) => {
	const user = c.get("user");
	return c.json({
		id: user.id,
		email: user.email,
		name: user.name,
		tier: { name: user.tier.name, admin: !!user.tier.admin },
		usage: await usage(c.env, user),
	});
});

/** Step 1: reserve a quota slot and hand the browser a one-time upload URL. */
api.post("/uploads", async (c) => {
	const user = c.get("user");
	const body = await c.req.json<{ filename?: unknown }>().catch(() => ({}) as { filename?: unknown });
	const filename = typeof body.filename === "string" ? body.filename.slice(0, 255) : null;

	const { id, uploadURL } = await c.env.IMAGES.hosted.createDirectUpload({
		creator: user.id,
		metadata: { app: "nimbus", userId: user.id },
		expiresIn: UPLOAD_LINK_TTL_SECONDS,
	});

	if (!(await reserveSlot(c.env, user, id, filename))) {
		await c.env.IMAGES.hosted.image(id).delete();
		return c.json({ error: quotaMessage(user) }, 403);
	}
	return c.json({ id, uploadURL });
});

/** Step 3: the browser finished uploading; confirm with Images and mark the row ready. */
api.post("/uploads/:id/complete", async (c) => {
	const user = c.get("user");
	const row = await c.env.DB.prepare(`SELECT * FROM images WHERE id = ? AND user_id = ?`).bind(c.req.param("id"), user.id).first<ImageRow>();
	if (!row) return c.json({ error: "Upload not found" }, 404);
	if (row.status === "pending") {
		const state = await reconcile(c.env, row);
		if (state === "gone") return c.json({ error: "Upload expired or failed. Please try again." }, 410);
		if (state === "pending") return c.json({ error: "Images hasn't received the file yet." }, 409);
	}
	const fresh = await c.env.DB.prepare(`SELECT * FROM images WHERE id = ?`).bind(row.id).first<ImageRow>();
	return c.json(toDto(c.env, new URL(c.req.url).origin, fresh!));
});

/**
 * The browser gave up on an upload (the transfer failed or was abandoned):
 * drop the Images draft and the pending row now, so the quota slot comes back
 * right away instead of after the 30-minute reconcile.
 */
api.delete("/uploads/:id", async (c) => {
	const user = c.get("user");
	const row = await c.env.DB.prepare(`SELECT * FROM images WHERE id = ? AND user_id = ?`).bind(c.req.param("id"), user.id).first<ImageRow>();
	if (!row) return c.json({ ok: true }); // already gone: cancelling is idempotent
	if (row.status !== "pending") return c.json({ error: "This upload already finished. Delete the image instead." }, 409);
	try {
		await c.env.IMAGES.hosted.image(row.id).delete();
	} catch (err) {
		// The draft may never have been created or already expired; the row is what holds the slot.
		console.warn("cancel: Images delete failed", row.id, err);
	}
	await c.env.DB.prepare(`DELETE FROM images WHERE id = ? AND status = 'pending'`).bind(row.id).run();
	return c.json({ ok: true });
});

api.get("/images", async (c) => {
	const user = c.get("user");
	const all = c.req.query("all") === "1" && !!user.tier.admin;
	const cursor = c.req.query("cursor");
	const [cAt, cId] = cursor ? [Number(cursor.split("_")[0]), cursor.slice(cursor.indexOf("_") + 1)] : [Number.MAX_SAFE_INTEGER, ""];

	const { results } = await c.env.DB.prepare(
		`SELECT i.*, u.email AS owner_email
		   FROM images i JOIN users u ON u.id = i.user_id
		  WHERE i.status = 'ready'
		    AND (?1 OR i.user_id = ?2)
		    AND (i.created_at < ?3 OR (i.created_at = ?3 AND i.id < ?4))
		  ORDER BY i.created_at DESC, i.id DESC
		  LIMIT ?5`,
	)
		.bind(all ? 1 : 0, user.id, cAt, cId, PAGE_SIZE + 1)
		.all<ImageRow>();

	const page = results.slice(0, PAGE_SIZE);
	const last = page.at(-1);
	const origin = new URL(c.req.url).origin;
	return c.json({
		images: page.map((r) => toDto(c.env, origin, all ? r : { ...r, owner_email: undefined })),
		cursor: results.length > PAGE_SIZE && last ? `${last.created_at}_${last.id}` : null,
	});
});

api.delete("/images/:id", async (c) => {
	const user = c.get("user");
	const row = await c.env.DB.prepare(`SELECT * FROM images WHERE id = ?`).bind(c.req.param("id")).first<ImageRow>();
	if (!row || (row.user_id !== user.id && !user.tier.admin)) return c.json({ error: "Image not found" }, 404);
	await c.env.IMAGES.hosted.image(row.id).delete();
	await c.env.DB.prepare(`DELETE FROM images WHERE id = ?`).bind(row.id).run();
	return c.json({ ok: true });
});

/** Most ids one bulk request may name; the browser sends bigger selections in chunks. */
const BULK_MAX = 50;

/**
 * Delete several images at once. Ids the caller may not touch (someone else's
 * image, unless they're an admin) are reported as not found, like the single delete.
 */
api.post("/images/bulk-delete", async (c) => {
	const user = c.get("user");
	const body = await c.req.json<{ ids?: unknown }>().catch(() => ({}) as { ids?: unknown });
	if (!Array.isArray(body.ids) || !body.ids.every((id) => typeof id === "string")) return c.json({ error: "ids must be a list of image ids" }, 400);
	const ids = [...new Set(body.ids as string[])];
	if (ids.length === 0) return c.json({ deleted: [], failed: [], notFound: [] });
	if (ids.length > BULK_MAX) return c.json({ error: `At most ${BULK_MAX} images per request` }, 400);

	const { results: rows } = await c.env.DB.prepare(
		`SELECT id FROM images WHERE id IN (${ids.map(() => "?").join(",")}) AND (? OR user_id = ?)`,
	)
		.bind(...ids, user.tier.admin ? 1 : 0, user.id)
		.all<{ id: string }>();
	const allowed = new Set(rows.map((r) => r.id));

	// Remove from Images first, so a row only disappears once its bytes are gone (or were never there).
	const outcomes = await Promise.allSettled([...allowed].map((id) => c.env.IMAGES.hosted.image(id).delete()));
	const deleted: string[] = [];
	const failed: string[] = [];
	[...allowed].forEach((id, i) => {
		if (outcomes[i].status === "fulfilled") deleted.push(id);
		else {
			console.error("bulk delete: Images delete failed", id, outcomes[i].reason);
			failed.push(id);
		}
	});
	if (deleted.length) await c.env.DB.batch(deleted.map((id) => c.env.DB.prepare(`DELETE FROM images WHERE id = ?`).bind(id)));

	return c.json({ deleted, failed, notFound: ids.filter((id) => !allowed.has(id)) });
});

/** Local development only (IMAGE_DELIVERY_BASE=local); 404 everywhere else. */
api.get("/dev-image/:id", async (c) => {
	if (c.env.IMAGE_DELIVERY_BASE !== "local") return c.json({ error: "Not found" }, 404);
	const bytes = await c.env.IMAGES.hosted.image(c.req.param("id")).bytes();
	return bytes ? new Response(bytes) : c.json({ error: "Not found" }, 404);
});

/** Cron: settle abandoned uploads, and drop expired sessions and expired private links. */
export async function cleanup(env: Env): Promise<void> {
	const cutoff = Date.now() - UPLOAD_LINK_TTL_SECONDS * 1000;
	const { results } = await env.DB.prepare(`SELECT * FROM images WHERE status = 'pending' AND created_at < ? LIMIT 100`).bind(cutoff).all<ImageRow>();
	for (const row of results) {
		try {
			await reconcile(env, row);
		} catch (err) {
			console.error("reconcile failed", row.id, err);
		}
	}
	await env.DB.batch([
		env.DB.prepare(`DELETE FROM sessions WHERE expires_at < ?`).bind(Date.now()),
		env.DB.prepare(`DELETE FROM share_links WHERE expires_at < ?`).bind(Date.now()),
	]);
}
