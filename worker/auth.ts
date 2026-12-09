import { Hono, type Context, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { resolveTier, type Tier } from "./tiers.ts";

export interface SessionUser {
	id: string;
	email: string | null;
	name: string | null;
	groups: string[];
	tier: Tier;
}

export type AppEnv = { Bindings: Env; Variables: { user: SessionUser } };

const SESSION_COOKIE = "nimbus_session";
const LOGIN_COOKIE = "nimbus_oidc";
// Readable by the page (not HttpOnly) and holds nothing secret: it only tells the static landing
// page that this browser has signed in before, so anonymous visitors never trigger a Worker request.
const HINT_COOKIE = "nimbus_hint";
const SESSION_TTL_SECONDS = 24 * 60 * 60;
const LOGIN_TTL_SECONDS = 10 * 60;

// ---------- small crypto helpers ----------

function base64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(bytes = 32): string {
	return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function sha256(input: string): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)));
}

export async function hashToken(token: string): Promise<string> {
	return [...(await sha256(token))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- OIDC discovery (cached per isolate) ----------

interface Discovery {
	issuer: string;
	authorization_endpoint: string;
	token_endpoint: string;
	userinfo_endpoint?: string;
	jwks_uri: string;
	token_endpoint_auth_methods_supported?: string[];
}

/** Optional settings with defaults, so a minimal config only needs the issuer and client ID. */
function setting(env: Env, key: string, fallback: string): string {
	const value = (env as unknown as Record<string, unknown>)[key];
	return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

/**
 * Read the groups claim. Supports plain names ("groups"), namespaced URL claims
 * ("https://example.com/groups", as Auth0 uses) and nested paths ("realm_access.roles", as Keycloak uses).
 */
export function readGroups(claims: Record<string, unknown>, claimName: string): string[] | null {
	let value: unknown = claims[claimName];
	if (value === undefined && claimName.includes(".")) {
		value = claimName.split(".").reduce<unknown>((obj, key) => (obj && typeof obj === "object" ? (obj as Record<string, unknown>)[key] : undefined), claims);
	}
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.filter((g): g is string => typeof g === "string");
	return null;
}

let discoveryCache: { issuer: string; doc: Discovery; jwks: ReturnType<typeof createRemoteJWKSet>; at: number } | null = null;

async function getDiscovery(env: Env) {
	const issuer = env.OIDC_ISSUER as string;
	if (discoveryCache && discoveryCache.issuer === issuer && Date.now() - discoveryCache.at < 60 * 60 * 1000) {
		return discoveryCache;
	}
	const url = issuer.replace(/\/?$/, "/") + ".well-known/openid-configuration";
	const res = await fetch(url, { headers: { accept: "application/json" } });
	if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status} from ${url}`);
	const doc = (await res.json()) as Discovery;
	discoveryCache = { issuer, doc, jwks: createRemoteJWKSet(new URL(doc.jwks_uri)), at: Date.now() };
	return discoveryCache;
}

// ---------- sessions ----------

function cookieOpts(maxAge: number, path = "/") {
	return { path, httpOnly: true, secure: true, sameSite: "Lax" as const, maxAge };
}

function setHint(c: Context<AppEnv>) {
	setCookie(c, HINT_COOKIE, "1", { ...cookieOpts(SESSION_TTL_SECONDS), httpOnly: false });
}

export async function loadSessionUser(c: Context<AppEnv>): Promise<SessionUser | null> {
	const token = getCookie(c, SESSION_COOKIE);
	if (!token) return null;
	const row = await c.env.DB.prepare(
		`SELECT u.id, u.email, u.name, u.groups
		   FROM sessions s JOIN users u ON u.id = s.user_id
		  WHERE s.token_hash = ? AND s.expires_at > ?`,
	)
		.bind(await hashToken(token), Date.now())
		.first<{ id: string; email: string | null; name: string | null; groups: string }>();
	return row ? userFromRow(c.env, row) : null;
}

/** Build the request's user from a users row; null when the user is no longer in any tier. */
export function userFromRow(env: Env, row: { id: string; email: string | null; name: string | null; groups: string }): SessionUser | null {
	const groups = JSON.parse(row.groups) as string[];
	// Re-resolve on every request so edits to TIERS take effect immediately.
	const tier = resolveTier(env, groups);
	if (!tier) return null;
	return { id: row.id, email: row.email, name: row.name, groups, tier };
}

/** Requires a signed-in user; also rejects cross-origin writes. */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
	if (c.req.method !== "GET" && c.req.method !== "HEAD") {
		const origin = c.req.header("origin");
		if (origin && origin !== new URL(c.req.url).origin) {
			return c.json({ error: "Cross-origin request rejected" }, 403);
		}
	}
	const user = await loadSessionUser(c);
	if (!user) return c.json({ error: "Not signed in" }, 401);
	c.set("user", user);
	await next();
};

// ---------- routes: /auth/* ----------

export const auth = new Hono<AppEnv>();

// Already signed in to Nimbus -> straight in; otherwise a round trip through the identity provider
// (silent when the user is already signed in there, e.g. from a dashboard tile via /launch).
auth.get("/login", async (c) => {
	const returnTo = safeReturnTo(c.req.query("returnTo"));
	if (await loadSessionUser(c)) {
		setHint(c);
		return c.redirect(returnTo, 302);
	}

	const { doc } = await getDiscovery(c.env);
	const state = randomToken(16);
	const nonce = randomToken(16);
	const verifier = randomToken(32);
	const challenge = base64url(await sha256(verifier));

	setCookie(c, LOGIN_COOKIE, base64url(new TextEncoder().encode(JSON.stringify({ state, nonce, verifier, returnTo }))), cookieOpts(LOGIN_TTL_SECONDS, "/auth"));

	const url = new URL(doc.authorization_endpoint);
	url.search = new URLSearchParams({
		response_type: "code",
		client_id: c.env.OIDC_CLIENT_ID as string,
		redirect_uri: redirectUri(c),
		scope: setting(c.env, "OIDC_SCOPES", "openid email profile"),
		state,
		nonce,
		code_challenge: challenge,
		code_challenge_method: "S256",
	}).toString();
	return c.redirect(url.toString(), 302);
});

auth.get("/callback", async (c) => {
	const raw = getCookie(c, LOGIN_COOKIE);
	deleteCookie(c, LOGIN_COOKIE, { path: "/auth", secure: true });
	if (!raw) return errorPage(c, 400, "Your sign-in attempt expired. Please try again.");

	const saved = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0)))) as {
		state: string;
		nonce: string;
		verifier: string;
		returnTo: string;
	};

	const error = c.req.query("error");
	if (error) return errorPage(c, 400, `Your identity provider returned an error: ${error}`);
	const code = c.req.query("code");
	if (!code || c.req.query("state") !== saved.state) return errorPage(c, 400, "Invalid sign-in response. Please try again.");

	const { doc, jwks } = await getDiscovery(c.env);

	// Authenticate the client the way the provider says it supports. The OIDC default, when the
	// provider doesn't say, is HTTP Basic (client_secret_basic).
	const clientId = c.env.OIDC_CLIENT_ID as string;
	const methods = doc.token_endpoint_auth_methods_supported;
	const useBasic = !methods || methods.includes("client_secret_basic");
	const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri(c), code_verifier: saved.verifier });
	const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
	if (useBasic) {
		headers.authorization = `Basic ${btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(c.env.OIDC_CLIENT_SECRET)}`)}`;
	} else {
		form.set("client_id", clientId);
		form.set("client_secret", c.env.OIDC_CLIENT_SECRET);
	}
	const tokenRes = await fetch(doc.token_endpoint, { method: "POST", headers, body: form });
	if (!tokenRes.ok) {
		console.error("token exchange failed", tokenRes.status, await tokenRes.text());
		return errorPage(c, 502, "Could not complete sign-in with your identity provider.");
	}
	const tokens = (await tokenRes.json()) as { id_token?: string; access_token?: string };
	if (!tokens.id_token) return errorPage(c, 502, "Your identity provider did not return an ID token.");

	let claims: JWTPayload & { email?: string; name?: string; preferred_username?: string };
	const verify = (keys: typeof jwks) =>
		jwtVerify(tokens.id_token!, keys, { issuer: doc.issuer, audience: c.env.OIDC_CLIENT_ID as string });
	try {
		try {
			({ payload: claims } = await verify(jwks));
		} catch (err) {
			// The provider rotated its signing key: drop cached keys and try once more with fresh ones.
			if ((err as { code?: string }).code !== "ERR_JWKS_NO_MATCHING_KEY") throw err;
			discoveryCache = null;
			({ payload: claims } = await verify((await getDiscovery(c.env)).jwks));
		}
	} catch (err) {
		console.error("id_token verification failed", err);
		return errorPage(c, 401, "Could not verify your sign-in token.");
	}
	if (claims.nonce !== saved.nonce || !claims.sub) return errorPage(c, 401, "Sign-in token did not match this request.");

	// Some providers only put groups in the userinfo response, not the ID token.
	const groupsClaim = setting(c.env, "OIDC_GROUPS_CLAIM", "groups");
	let groupList = readGroups(claims, groupsClaim);
	if (!groupList && doc.userinfo_endpoint && tokens.access_token) {
		const info = await fetch(doc.userinfo_endpoint, { headers: { authorization: `Bearer ${tokens.access_token}` } });
		if (info.ok) groupList = readGroups((await info.json()) as Record<string, unknown>, groupsClaim);
	}
	groupList ??= [];

	const tier = resolveTier(c.env, groupList);
	if (!tier) {
		// Removed from every tier group: store that, so their other open sessions lose access too.
		await c.env.DB.prepare(`UPDATE users SET groups = ? WHERE id = ?`).bind(JSON.stringify(groupList), claims.sub).run();
		return errorPage(c, 403, "Your account is signed in, but it is not in any of the groups allowed to use this service. Ask an admin to add you.");
	}

	const now = Date.now();
	const token = randomToken();
	await c.env.DB.batch([
		c.env.DB.prepare(
			`INSERT INTO users (id, email, name, groups, created_at, last_login) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
			 ON CONFLICT(id) DO UPDATE SET email = ?2, name = ?3, groups = ?4, last_login = ?5`,
		).bind(claims.sub, claims.email ?? null, claims.name ?? claims.preferred_username ?? null, JSON.stringify(groupList), now),
		c.env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`).bind(
			await hashToken(token),
			claims.sub,
			now,
			now + SESSION_TTL_SECONDS * 1000,
		),
	]);
	setCookie(c, SESSION_COOKIE, token, cookieOpts(SESSION_TTL_SECONDS));
	setHint(c);
	return c.redirect(saved.returnTo, 302);
});

auth.post("/logout", async (c) => {
	const token = getCookie(c, SESSION_COOKIE);
	if (token) await c.env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(await hashToken(token)).run();
	deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
	deleteCookie(c, HINT_COOKIE, { path: "/", secure: true });
	return c.json({ ok: true });
});

function redirectUri(c: Context<AppEnv>): string {
	return new URL("/auth/callback", c.req.url).toString();
}

function safeReturnTo(value: string | undefined): string {
	return value && value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\") ? value : "/";
}

function errorPage(c: Context<AppEnv>, status: 400 | 401 | 403 | 502, message: string) {
	const escaped = message.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
	return c.html(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign-in problem</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px;color:#222}a{color:#f6821f}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}}</style>
<h1>Sign-in problem</h1><p>${escaped}</p><p><a href="/">Back to start</a></p>`,
		status,
	);
}
