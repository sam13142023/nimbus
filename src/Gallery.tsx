import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type ImageDto, type PrivateLink } from "./api.ts";
import { EmptyGalleryIllustration } from "./Brand.tsx";

export function Gallery({ admin, newImages, onDeleted }: { admin: boolean; newImages: ImageDto[]; onDeleted: () => void }) {
	const [images, setImages] = useState<ImageDto[]>([]);
	const [cursor, setCursor] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [showAll, setShowAll] = useState(false);
	const [selected, setSelected] = useState<ImageDto | null>(null);
	const [deleted, setDeleted] = useState<Set<string>>(new Set());
	// Images changed since they were listed (made private or public), by id.
	const [changed, setChanged] = useState<Map<string, ImageDto>>(new Map());
	const [selecting, setSelecting] = useState(false);
	const [picked, setPicked] = useState<Set<string>>(new Set());
	const anchor = useRef<string | null>(null);

	const load = useCallback(
		async (from: string | null) => {
			setLoading(true);
			try {
				const page = await api.listImages(from, showAll);
				setImages((prev) => (from ? [...prev, ...page.images] : page.images));
				setCursor(page.cursor);
			} finally {
				setLoading(false);
			}
		},
		[showAll],
	);

	useEffect(() => {
		void load(null);
	}, [load]);

	// Newly uploaded images go first, without duplicating ones the list already has.
	const known = new Set(images.map((i) => i.id));
	const all = [...newImages.filter((i) => !known.has(i.id)), ...images].filter((i) => !deleted.has(i.id)).map((i) => changed.get(i.id) ?? i);

	const onChanged = (img: ImageDto) => {
		setChanged((prev) => new Map(prev).set(img.id, img));
		setSelected(img);
	};

	const remove = async (img: ImageDto) => {
		if (!confirm(`Delete ${img.filename ?? "this image"}? Links to it will stop working.`)) return;
		await api.deleteImage(img.id);
		setDeleted((prev) => new Set(prev).add(img.id));
		setSelected(null);
		onDeleted();
	};

	const exitSelect = useCallback(() => {
		setSelecting(false);
		setPicked(new Set());
		anchor.current = null;
	}, []);

	/** Toggle one tile; with Shift, set the whole run from the last tile clicked to this one. */
	const toggle = (img: ImageDto, range: boolean) => {
		const from = range && anchor.current ? all.findIndex((i) => i.id === anchor.current) : -1;
		const to = all.findIndex((i) => i.id === img.id);
		setPicked((prev) => {
			const next = new Set(prev);
			if (from >= 0) {
				const on = !prev.has(img.id);
				for (const i of all.slice(Math.min(from, to), Math.max(from, to) + 1)) {
					if (on) next.add(i.id);
					else next.delete(i.id);
				}
			} else if (next.has(img.id)) next.delete(img.id);
			else next.add(img.id);
			return next;
		});
		anchor.current = img.id;
	};

	const chosen = all.filter((i) => picked.has(i.id));

	const removeMany = async (): Promise<string | null> => {
		const n = chosen.length;
		if (!confirm(`Delete ${n} image${n === 1 ? "" : "s"}? Links to ${n === 1 ? "it" : "them"} will stop working.`)) return null;
		const gone: string[] = [];
		let failed = 0;
		try {
			for (let i = 0; i < chosen.length; i += 25) {
				const res = await api.deleteImages(chosen.slice(i, i + 25).map((c) => c.id));
				gone.push(...res.deleted, ...res.notFound);
				failed += res.failed.length;
			}
		} catch (err) {
			failed = n - gone.length;
			console.error(err);
		} finally {
			if (gone.length) {
				setDeleted((prev) => new Set([...prev, ...gone]));
				setPicked((prev) => new Set([...prev].filter((id) => !gone.includes(id))));
				onDeleted();
			}
		}
		if (failed) return `${failed} image${failed === 1 ? "" : "s"} couldn't be deleted. They're still selected, so you can try again.`;
		exitSelect();
		return null;
	};

	useEffect(() => {
		if (!selecting || selected) return;
		const onKey = (e: KeyboardEvent) => e.key === "Escape" && exitSelect();
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [selecting, selected, exitSelect]);

	return (
		<section className="gallery">
			<div className="gallery-head">
				<h2>{showAll ? "All images" : "Your images"}</h2>
				<div className="gallery-tools">
					{admin && (
						<label className="toggle">
							<input
								type="checkbox"
								checked={showAll}
								onChange={(e) => {
									// A selection belongs to one view: switching between "yours" and "everyone's" starts over.
									exitSelect();
									setShowAll(e.target.checked);
								}}
							/>{" "}
							Show everyone's
						</label>
					)}
					{all.length > 0 && (
						<button className="ghost small" onClick={() => (selecting ? exitSelect() : setSelecting(true))}>
							{selecting ? "Done" : "Select"}
						</button>
					)}
				</div>
			</div>
			{all.length === 0 && !loading && (
				<div className="empty">
					<EmptyGalleryIllustration />
					<p className="muted">No images yet. Upload one above.</p>
				</div>
			)}
			<div className={selecting ? "grid selecting" : "grid"}>
				{all.map((img) => (
					<button
						key={img.id}
						className={picked.has(img.id) ? "tile picked" : "tile"}
						aria-pressed={selecting ? picked.has(img.id) : undefined}
						onClick={(e) => {
							// Ctrl/Cmd-click starts a selection straight from the grid.
							if (selecting || e.metaKey || e.ctrlKey) {
								setSelecting(true);
								toggle(img, e.shiftKey);
							} else setSelected(img);
						}}
						title={img.filename ?? img.id}
					>
						{selecting && <span className="check" aria-hidden="true" />}
						{img.private && (
							<span className="lock" title="Private" aria-label="Private">
								<LockIcon />
							</span>
						)}
						<img
							src={img.thumbUrl}
							alt={img.filename ?? ""}
							loading="lazy"
							onError={(e) => {
								// Fall back to the full-size variant if the thumbnail variant doesn't exist yet.
								const el = e.currentTarget;
								if (el.src !== img.url) el.src = img.url;
							}}
						/>
					</button>
				))}
			</div>
			{cursor && (
				<div className="more">
					<button className="ghost" disabled={loading} onClick={() => void load(cursor)}>
						{loading ? "Loading…" : "Load more"}
					</button>
				</div>
			)}
			{selecting && (
				<SelectionBar
					chosen={chosen}
					total={all.length}
					onSelectAll={() => setPicked(new Set(all.map((i) => i.id)))}
					onClear={() => setPicked(new Set())}
					onDelete={removeMany}
					onDone={exitSelect}
				/>
			)}
			{selected && <Detail img={selected} onClose={() => setSelected(null)} onDelete={() => void remove(selected)} onChanged={onChanged} />}
		</section>
	);
}

const FORMATS = ["URL", "Short link", "Markdown", "HTML", "BBCode"] as const;
type Format = (typeof FORMATS)[number];

/** The image's link in a format. Pass url to format another link to it, such as a private link. */
function linkAs(img: ImageDto, format: Format, url = img.url): string {
	const name = img.filename ?? "image";
	switch (format) {
		case "URL":
			return url;
		case "Short link":
			return img.shareUrl ?? url;
		case "Markdown":
			return `![${name}](${url})`;
		case "HTML":
			return `<img src="${url}" alt="${name.replace(/"/g, "&quot;")}">`;
		case "BBCode":
			return `[img]${url}[/img]`;
	}
}

function SelectionBar({
	chosen,
	total,
	onSelectAll,
	onClear,
	onDelete,
	onDone,
}: {
	chosen: ImageDto[];
	total: number;
	onSelectAll: () => void;
	onClear: () => void;
	onDelete: () => Promise<string | null>;
	onDone: () => void;
}) {
	const [format, setFormat] = useState<Format>(() => {
		const saved = localStorage.getItem("nimbus.bulkFormat");
		return FORMATS.find((f) => f === saved) ?? "URL";
	});
	const [note, setNote] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const n = chosen.length;

	const copy = async () => {
		// Private images have no lasting link to copy: each needs its own expiring link.
		const shareable = chosen.filter((img) => !img.private);
		const skipped = n - shareable.length;
		if (shareable.length) await navigator.clipboard.writeText(shareable.map((img) => linkAs(img, format)).join("\n"));
		const copied = shareable.length ? `Copied ${shareable.length} link${shareable.length === 1 ? "" : "s"}` : "Nothing copied";
		setNote(skipped ? `${copied}. Skipped ${skipped} private image${skipped === 1 ? "" : "s"}: open one to make a link.` : copied);
		setTimeout(() => setNote(null), skipped ? 4000 : 1500);
	};

	return (
		<div className="selbar" role="toolbar" aria-label="Selected images">
			<span className="count">{n === 0 ? "Click images to select them" : `${n} selected`}</span>
			{note && <span className="note">{note}</span>}
			<div className="selbar-actions">
				{n < total ? (
					<button className="ghost small" onClick={onSelectAll}>
						Select all{total > 1 ? ` ${total}` : ""}
					</button>
				) : (
					<button className="ghost small" onClick={onClear}>
						Clear
					</button>
				)}
				<select
					value={format}
					aria-label="Link format"
					onChange={(e) => {
						const f = e.target.value as Format;
						setFormat(f);
						localStorage.setItem("nimbus.bulkFormat", f);
					}}
				>
					{FORMATS.map((f) => (
						<option key={f}>{f}</option>
					))}
				</select>
				<button className="ghost small" disabled={n === 0} onClick={() => void copy()}>
					Copy links
				</button>
				<button
					className="danger small"
					disabled={n === 0 || busy}
					onClick={async () => {
						setBusy(true);
						setNote(null);
						try {
							setNote(await onDelete());
						} finally {
							setBusy(false);
						}
					}}
				>
					{busy ? "Deleting…" : n > 0 ? `Delete ${n}` : "Delete"}
				</button>
				<button className="ghost small" onClick={onDone}>
					Done
				</button>
			</div>
		</div>
	);
}

function Detail({ img, onClose, onDelete, onChanged }: { img: ImageDto; onClose: () => void; onDelete: () => void; onChanged: (img: ImageDto) => void }) {
	const name = img.filename ?? "image";
	const formats = FORMATS.map((f) => [f, linkAs(img, f)] as const);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	const setPrivate = async (value: boolean) => {
		const warning = value
			? `Make ${name} private? Its current links stop working. You can then make links that expire.`
			: `Make ${name} public? Anyone with its address can see it, and its private links are removed.`;
		if (!confirm(warning)) return;
		setBusy(true);
		setError(null);
		try {
			const fresh = await api.setPrivate(img.id, value);
			onChanged({ ...fresh, ownerEmail: img.ownerEmail });
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Couldn't change this image. Try again.");
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="overlay" onClick={onClose}>
			<div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={name}>
				<div className="preview">
					<img src={img.url} alt={name} />
				</div>
				<div className="meta">
					<div className="title">
						<strong>
							{name}
							{img.private && <span className="badge">Private</span>}
						</strong>
						<span className="muted">
							{new Date(img.createdAt).toLocaleString()}
							{img.ownerEmail ? ` · ${img.ownerEmail}` : ""}
						</span>
					</div>
					{img.private ? <PrivateLinks img={img} /> : formats.map(([label, value]) => <CopyRow key={label} label={label} value={value} />)}
					{error && <p className="error">{error}</p>}
					<div className="actions">
						{!img.private && (
							<a className="ghost button" href={img.url} target="_blank" rel="noreferrer">
								Open
							</a>
						)}
						<button className="ghost" disabled={busy} onClick={() => void setPrivate(!img.private)}>
							{img.private ? "Make public" : "Make private"}
						</button>
						<button className="danger" onClick={onDelete}>
							Delete
						</button>
						<button className="ghost" onClick={onClose}>
							Close
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}

const HOUR = 60 * 60;
const DAY = 24 * HOUR;
const LIFETIMES: [string, number][] = [
	["1 hour", HOUR],
	["1 day", DAY],
	["7 days", 7 * DAY],
	["30 days", 30 * DAY],
	["1 year", 365 * DAY],
];

function expiryLabel(at: number): string {
	const d = new Date(at);
	const soon = at - Date.now() < DAY * 1000;
	return soon ? `Until ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : `Until ${d.toLocaleDateString([], { month: "short", day: "numeric" })}`;
}

/** A private image's expiring links: make one, copy one, revoke one. */
function PrivateLinks({ img }: { img: ImageDto }) {
	const [links, setLinks] = useState<PrivateLink[] | null>(null);
	const [lifetime, setLifetime] = useState(() => Number(localStorage.getItem("nimbus.linkLifetime")) || 7 * DAY);
	const [format, setFormat] = useState<Format>("URL");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let live = true;
		api
			.listLinks(img.id)
			.then((res) => live && setLinks(res.links))
			.catch(() => live && setError("Couldn't load this image's links."));
		return () => {
			live = false;
		};
	}, [img.id]);

	const create = async () => {
		setBusy(true);
		setError(null);
		try {
			const link = await api.createLink(img.id, lifetime);
			setLinks((prev) => [link, ...(prev ?? [])]);
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Couldn't make a link. Try again.");
		} finally {
			setBusy(false);
		}
	};

	const revoke = async (link: PrivateLink) => {
		setError(null);
		try {
			await api.revokeLink(img.id, link.token);
			setLinks((prev) => (prev ?? []).filter((l) => l.token !== link.token));
		} catch {
			setError("Couldn't revoke that link. Try again.");
		}
	};

	return (
		<div className="private-links">
			<p className="muted small-print">Only people with a link below can see this image. Each link stops working when it expires or when you revoke it.</p>
			<div className="link-maker">
				<select value={lifetime} aria-label="Link lasts" onChange={(e) => {
					const v = Number(e.target.value);
					setLifetime(v);
					localStorage.setItem("nimbus.linkLifetime", String(v));
				}}>
					{LIFETIMES.map(([label, seconds]) => (
						<option key={seconds} value={seconds}>
							Lasts {label}
						</option>
					))}
				</select>
				<button className="ghost" disabled={busy} onClick={() => void create()}>
					{busy ? "Making…" : "Make link"}
				</button>
				{!!links?.length && (
					<select value={format} aria-label="Link format" onChange={(e) => setFormat(e.target.value as Format)}>
						{FORMATS.filter((f) => f !== "Short link").map((f) => (
							<option key={f}>{f}</option>
						))}
					</select>
				)}
			</div>
			{links === null && !error && <p className="muted small-print">Loading links…</p>}
			{links?.length === 0 && <p className="muted small-print">No links yet.</p>}
			{links?.map((link) => (
				<div key={link.token} className="link-row" title={`Expires ${new Date(link.expiresAt).toLocaleString()}`}>
					<CopyRow label={expiryLabel(link.expiresAt)} value={linkAs(img, format, link.url)} />
					<button className="ghost" aria-label="Revoke link" onClick={() => void revoke(link)}>
						Revoke
					</button>
				</div>
			))}
			{error && <p className="error">{error}</p>}
		</div>
	);
}

function LockIcon() {
	return (
		<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
			<rect x="4" y="11" width="16" height="10" rx="2" />
			<path d="M8 11V7a4 4 0 0 1 8 0v4" />
		</svg>
	);
}

export function CopyRow({ label, value }: { label: string; value: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<div className="copyrow">
			<span className="label">{label}</span>
			<input readOnly value={value} onFocus={(e) => e.currentTarget.select()} />
			<button
				className="ghost"
				onClick={async () => {
					await navigator.clipboard.writeText(value);
					setCopied(true);
					setTimeout(() => setCopied(false), 1200);
				}}
			>
				{copied ? "Copied" : "Copy"}
			</button>
		</div>
	);
}
