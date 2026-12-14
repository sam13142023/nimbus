import { Hono } from "hono";
import { randomToken, type AppEnv, type SessionUser } from "./auth.ts";
import { deliveryUrl, signedDeliveryUrl, toDto, type ImageRow } from "./images.ts";

/** Choices for how long a private link lives, shortest one hour, longest a year. */
const MIN_LINK_SECONDS = 60 * 60;
const MAX_LINK_SECONDS = 365 * 24 * 60 * 60;
const MAX_LINKS_PER_IMAGE = 50;
/**
 * A private link redirects to an image URL signed for at most this long, so whoever kept the
 * redirect target loses access soon after the link expires or is revoked.
 */
const REDIRECT_SIGNED_TTL_SECONDS = 60 * 60;
/** How long the URL behind the owner's own view of a private image stays signed. */
const VIEW_SIGNED_TTL_SECONDS = 60 * 60;

interface LinkRow {
	token: string;
	created_at: number;
	expires_at: number;
}

const linkDto = (origin: string, row: LinkRow) => ({
	token: row.token,
	url: `${origin}/i/${row.token}`,
	createdAt: row.created_at,
	expiresAt: row.expires_at,
});

/** The image, if this user may manage it: their own, or anyone's for an admin. */
async function findImage(env: Env, user: SessionUser, id: string): Promise<ImageRow | null> {
	const row = await env.DB.prepare(`SELECT * FROM images WHERE id = ? AND status = 'ready'`).bind(id).first<ImageRow>();
	return row && (row.user_id === user.id || user.tier.admin) ? row : null;
}

// ---------- /api/images/:id/... : privacy and private links ----------

/** Mounted under the /api app, whose session check runs first. */
export const links = new Hono<AppEnv>();

/** Make an image private (only expiring links work) or public again (its short link works for anyone). */
links.post("/:id/privacy", async (c) => {
	const user = c.get("user");
	const body = await c.req.json<{ private?: unknown }>().catch(() => ({}) as { private?: unknown });
	if (typeof body.private !== "boolean") return c.json({ error: "private must be true or false" }, 400);
	const row = await findImage(c.env, user, c.req.param("id"));
	if (!row) return c.json({ error: "Image not found" }, 404);

	if (!!row.private !== body.private) {
		try {
			await c.env.IMAGES.hosted.image(row.id).update({ requireSignedURLs: body.private });
		} catch (err) {
			console.error("privacy: Images update failed", row.id, err);
			// Cloudflare Images refuses signed URLs for images stored under a custom ID,
			// which is how uploads from other apps were stored before private images existed.
			return c.json({ error: "Cloudflare Images couldn't change this image's privacy. Images uploaded from other apps before private images existed can't be made private: upload it again to make it private." }, 409);
		}
		// Going public: expiring links have nothing left to protect, so drop them.
		await c.env.DB.batch([
			c.env.DB.prepare(`UPDATE images SET private = ? WHERE id = ?`).bind(body.private ? 1 : 0, row.id),
			...(body.private ? [] : [c.env.DB.prepare(`DELETE FROM share_links WHERE image_id = ?`).bind(row.id)]),
		]);
	}
	// The image's URLs change with its privacy (signed or not), so send the fresh ones.
	return c.json(toDto(c.env, new URL(c.req.url).origin, { ...row, private: body.private ? 1 : 0 }));
});

/**
 * How the owner (or an admin) sees a private image: a redirect to a URL signed for an hour.
 * The browser may reuse the redirect for most of that hour, so the gallery stays cached.
 */
links.get("/:id/view/:size", async (c) => {
	const size = c.req.param("size");
	if (size !== "full" && size !== "thumb") return c.json({ error: "Not found" }, 404);
	const row = await findImage(c.env, c.get("user"), c.req.param("id"));
	if (!row) return c.json({ error: "Image not found" }, 404);
	const variant = (size === "full" ? c.env.FULL_VARIANT : c.env.THUMB_VARIANT) as string;
	const target = row.private ? await signedDeliveryUrl(c.env, row.id, variant, VIEW_SIGNED_TTL_SECONDS) : deliveryUrl(c.env, row.id, variant);
	c.header("cache-control", `private, max-age=${VIEW_SIGNED_TTL_SECONDS - 10 * 60}`);
	return c.redirect(target, 302);
});

links.get("/:id/links", async (c) => {
	const row = await findImage(c.env, c.get("user"), c.req.param("id"));
	if (!row) return c.json({ error: "Image not found" }, 404);
	const { results } = await c.env.DB.prepare(
		`SELECT token, created_at, expires_at FROM share_links WHERE image_id = ? AND expires_at > ? ORDER BY expires_at DESC`,
	)
		.bind(row.id, Date.now())
		.all<LinkRow>();
	const origin = new URL(c.req.url).origin;
	return c.json({ links: results.map((r) => linkDto(origin, r)) });
});

/** Create an expiring link to a private image. Body: { expiresIn: seconds }. */
links.post("/:id/links", async (c) => {
	const user = c.get("user");
	const body = await c.req.json<{ expiresIn?: unknown }>().catch(() => ({}) as { expiresIn?: unknown });
	const seconds = typeof body.expiresIn === "number" ? Math.floor(body.expiresIn) : NaN;
	if (!(seconds >= MIN_LINK_SECONDS && seconds <= MAX_LINK_SECONDS)) {
		return c.json({ error: "expiresIn must be between one hour and one year, in seconds" }, 400);
	}
	const row = await findImage(c.env, user, c.req.param("id"));
	if (!row) return c.json({ error: "Image not found" }, 404);
	if (!row.private) return c.json({ error: "This image is public. Its short link already works for anyone." }, 409);

	const now = Date.now();
	const link: LinkRow = { token: randomToken(16), created_at: now, expires_at: now + seconds * 1000 };
	// Insert only while the image has room for another live link, in one statement.
	const result = await c.env.DB.prepare(
		`INSERT INTO share_links (token, image_id, created_by, created_at, expires_at)
		 SELECT ?1, ?2, ?3, ?4, ?5
		  WHERE (SELECT COUNT(*) FROM share_links WHERE image_id = ?2 AND expires_at > ?4) < ?6`,
	)
		.bind(link.token, row.id, user.id, link.created_at, link.expires_at, MAX_LINKS_PER_IMAGE)
		.run();
	if (!result.meta.changes) return c.json({ error: `An image can have at most ${MAX_LINKS_PER_IMAGE} links. Revoke some first.` }, 409);
	return c.json(linkDto(new URL(c.req.url).origin, link));
});

links.delete("/:id/links/:token", async (c) => {
	const row = await findImage(c.env, c.get("user"), c.req.param("id"));
	if (!row) return c.json({ error: "Image not found" }, 404);
	await c.env.DB.prepare(`DELETE FROM share_links WHERE token = ? AND image_id = ?`).bind(c.req.param("token"), row.id).run();
	return c.json({ ok: true });
});

// ---------- /i/<slug or token>: public links ----------

/**
 * A public image's short link (/i/<slug>), or an expiring link to a private image (/i/<token>).
 * Both redirect to the full-size image; a private one to a URL signed for a short time.
 */
export async function resolveShortLink(env: Env, key: string): Promise<Response> {
	const notFound = () => new Response("Image not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
	const full = env.FULL_VARIANT as string;

	const link = await env.DB.prepare(
		`SELECT l.expires_at, i.id FROM share_links l JOIN images i ON i.id = l.image_id
		  WHERE l.token = ? AND i.status = 'ready' AND i.private = 1`,
	)
		.bind(key)
		.first<{ expires_at: number; id: string }>();
	if (link) {
		const remaining = (link.expires_at - Date.now()) / 1000;
		if (remaining <= 0) return new Response("This link has expired", { status: 410, headers: { "content-type": "text/plain; charset=utf-8" } });
		const target = await signedDeliveryUrl(env, link.id, full, Math.min(remaining, REDIRECT_SIGNED_TTL_SECONDS));
		// Short cache, so revoking a link takes effect within a minute.
		return new Response(null, { status: 302, headers: { location: target, "cache-control": `private, max-age=${Math.min(60, Math.floor(remaining))}` } });
	}

	const image = await env.DB.prepare(`SELECT id FROM images WHERE slug = ? AND status = 'ready' AND private = 0`).bind(key).first<{ id: string }>();
	if (!image) return notFound();
	return new Response(null, { status: 302, headers: { location: deliveryUrl(env, image.id, full), "cache-control": "public, max-age=300" } });
}
