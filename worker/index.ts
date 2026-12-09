import { Hono } from "hono";
import { auth, type AppEnv } from "./auth.ts";
import { api, cleanup, deliveryUrl } from "./images.ts";
import { keys, v1 } from "./keys.ts";

const app = new Hono<AppEnv>();

app.route("/auth", auth);
// Mounted before /api so their own auth runs instead of the session check on /api/*.
app.route("/api/v1", v1);
app.route("/api/keys", keys);
app.route("/api", api);

// Public short link: /i/<slug> -> the full-size image.
app.get("/i/:slug", async (c) => {
	const row = await c.env.DB.prepare(`SELECT id FROM images WHERE slug = ? AND status = 'ready'`).bind(c.req.param("slug")).first<{ id: string }>();
	if (!row) return c.text("Image not found", 404);
	c.header("cache-control", "public, max-age=300");
	return c.redirect(deliveryUrl(c.env, row.id, c.env.FULL_VARIANT as string), 302);
});

app.notFound((c) => c.json({ error: "Not found" }, 404));
app.onError((err, c) => {
	console.error(err);
	return c.json({ error: "Something went wrong" }, 500);
});

export default {
	fetch: app.fetch,
	async scheduled(_controller, env, ctx) {
		ctx.waitUntil(cleanup(env));
	},
} satisfies ExportedHandler<Env>;
