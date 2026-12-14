import { Hono } from "hono";
import { auth, type AppEnv } from "./auth.ts";
import { api, cleanup } from "./images.ts";
import { links, resolveShortLink } from "./links.ts";
import { keys, v1 } from "./keys.ts";

const app = new Hono<AppEnv>();

app.route("/auth", auth);
// Mounted before /api so their own auth runs instead of the session check on /api/*.
app.route("/api/v1", v1);
app.route("/api/keys", keys);
api.route("/images", links);
app.route("/api", api);

// Public links: /i/<slug> for a public image, /i/<token> for an expiring link to a private one.
app.get("/i/:key", (c) => resolveShortLink(c.env, c.req.param("key")));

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
