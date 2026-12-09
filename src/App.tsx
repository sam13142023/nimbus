import { useCallback, useEffect, useState } from "react";
import { ApiError, api, type ImageDto, type Me } from "./api.ts";
import { Uploader } from "./Uploader.tsx";
import { Gallery } from "./Gallery.tsx";
import { ApiKeys } from "./ApiKeys.tsx";
import { NimbusMark } from "./Brand.tsx";
import "./App.css";

// Routes (all served as static assets; only /api and /auth reach the Worker):
//   /            Landing page with an introduction and a sign-in button. It asks the Worker who you
//                are only when the nimbus_hint cookie says this browser has signed in before, so
//                anonymous visitors cost nothing.
//   /launch      Automatic sign-in, for an identity provider dashboard tile.
//   /signed-out  Where "Sign out" lands. Never signs you back in by itself.
const LAUNCH_PATH = "/launch";
const SIGNED_OUT_PATH = "/signed-out";
const AUTO_AT_KEY = "nimbus_auto_signin_at";
const AUTO_RETRY_MS = 60_000;

function store(): Storage | null {
	try {
		return window.sessionStorage;
	} catch {
		return null;
	}
}

const hasHint = () => /(?:^|;\s*)nimbus_hint=1(?:;|$)/.test(document.cookie);
const clearHint = () => {
	document.cookie = "nimbus_hint=; Max-Age=0; Path=/; Secure; SameSite=Lax";
};

function signInUrl() {
	const path = location.pathname;
	const returnTo = path === LAUNCH_PATH || path === SIGNED_OUT_PATH ? "/" : path + location.search;
	return `/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
}

/** /launch: false when an automatic attempt in the last minute didn't work (never loop). */
function mayAutoSignIn(): boolean {
	const s = store();
	if (!s) return true;
	if (Date.now() - Number(s.getItem(AUTO_AT_KEY) ?? 0) < AUTO_RETRY_MS) return false;
	s.setItem(AUTO_AT_KEY, String(Date.now()));
	return true;
}

type View = "loading" | "signingIn" | "landing" | "signedOut" | "ready" | "error";

export default function App() {
	const [me, setMe] = useState<Me | null>(null);
	const [view, setView] = useState<View>("loading");
	const [autoFailed, setAutoFailed] = useState(false);
	const [newImages, setNewImages] = useState<ImageDto[]>([]);
	const [showKeys, setShowKeys] = useState(false);
	const closeKeys = useCallback(() => setShowKeys(false), []);

	const showSignedOut = useCallback(() => {
		if (location.pathname === SIGNED_OUT_PATH) return setView("signedOut");
		if (location.pathname === LAUNCH_PATH) {
			if (mayAutoSignIn()) {
				setView("signingIn");
				location.replace(signInUrl());
				return;
			}
			history.replaceState(null, "", "/");
			setAutoFailed(true);
		}
		setView("landing");
	}, []);

	const refreshMe = useCallback(async () => {
		try {
			setMe(await api.me());
			setView("ready");
			store()?.removeItem(AUTO_AT_KEY);
			if (location.pathname === SIGNED_OUT_PATH || location.pathname === LAUNCH_PATH) history.replaceState(null, "", "/");
		} catch (err) {
			if (!(err instanceof ApiError && err.status === 401)) return setView("error");
			clearHint();
			showSignedOut();
		}
	}, [showSignedOut]);

	useEffect(() => {
		// No sign of a previous sign-in: show the static page without calling the Worker.
		if (hasHint()) void refreshMe();
		else showSignedOut();
	}, [refreshMe, showSignedOut]);

	if (view === "loading") return <div className="center muted">Loading…</div>;
	if (view === "signingIn") return <SigningIn />;
	if (view === "error") return <div className="center">Couldn't reach the server. Refresh to try again.</div>;
	if (view === "signedOut") return <SignedOut />;
	if (view === "landing" || !me) return <Landing autoFailed={autoFailed} />;

	const { used, max } = me.usage;
	const onUploaded = (img: ImageDto) => {
		setNewImages((prev) => [img, ...prev]);
		void refreshMe();
	};

	return (
		<div className="app">
			<header className="topbar">
				<div className="brand">
					<NimbusMark size={32} />
					<span>Nimbus</span>
				</div>
				<div className="account">
					<div className="usage" title={`${used} of ${max ?? "unlimited"} images used`}>
						<span>
							{used.toLocaleString()} / {max === null ? "∞" : max.toLocaleString()} images
						</span>
						{max !== null && (
							<div className="meter">
								<div style={{ width: `${Math.min(100, (used / max) * 100)}%` }} className={used >= max ? "full" : ""} />
							</div>
						)}
					</div>
					<span className="tier">{me.tier.name}</span>
					<span className="who">{me.name ?? me.email}</span>
					<button className="ghost" onClick={() => setShowKeys(true)}>
						API keys
					</button>
					<button
						className="ghost"
						onClick={async () => {
							await api.logout();
							location.replace(SIGNED_OUT_PATH);
						}}
					>
						Sign out
					</button>
				</div>
			</header>
			<main>
				<Uploader disabled={max !== null && used >= max} onUploaded={onUploaded} />
				<Gallery admin={me.tier.admin} newImages={newImages} onDeleted={() => void refreshMe()} />
			</main>
			{showKeys && <ApiKeys onClose={closeKeys} />}
		</div>
	);
}

function SigningIn() {
	return (
		<div className="center signin signing-in" role="status" aria-live="polite">
			<div className="signin-hero">
				<NimbusMark size={88} className="signin-mark" />
			</div>
			<p className="muted">Signing in to Nimbus</p>
		</div>
	);
}

function SignedOut() {
	return (
		<div className="center signin">
			<div className="signin-hero">
				<NimbusMark size={88} className="signin-mark" />
			</div>
			<div className="brand big">Nimbus</div>
			<p className="muted">You've signed out.</p>
			<a className="button" href={signInUrl()}>
				Sign in back
			</a>
		</div>
	);
}

const FEATURES: [string, string][] = [
	["Upload in seconds", "Drag and drop, paste from the clipboard, or pick several images at once."],
	["Share anywhere", "Copy a direct link, a short link, or ready-made Markdown, HTML and BBCode."],
	["Fast everywhere", "Images are stored on Cloudflare and delivered in the best format for each device."],
];

function Landing({ autoFailed }: { autoFailed: boolean }) {
	return (
		<div className="landing signin">
			<main className="landing-inner">
				<div className="signin-hero">
					<NimbusMark size={88} className="signin-mark" />
				</div>
				<h1 className="brand big">Nimbus</h1>
				<p className="landing-tagline">Private image hosting for screenshots, photos and everything you share.</p>
				{autoFailed && <p className="landing-notice">Automatic sign-in didn't work. Try again below.</p>}
				<a className="button landing-cta" href={signInUrl()}>
					Sign in Now
				</a>
				<p className="muted landing-note">Access is by invitation. Ask admin for an account to go.</p>
				<ul className="landing-features">
					{FEATURES.map(([title, body]) => (
						<li key={title}>
							<strong>{title}</strong>
							<span className="muted">{body}</span>
						</li>
					))}
				</ul>
			</main>
		</div>
	);
}
