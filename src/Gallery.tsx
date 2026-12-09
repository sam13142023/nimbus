import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ImageDto } from "./api.ts";
import { EmptyGalleryIllustration } from "./Brand.tsx";

export function Gallery({ admin, newImages, onDeleted }: { admin: boolean; newImages: ImageDto[]; onDeleted: () => void }) {
	const [images, setImages] = useState<ImageDto[]>([]);
	const [cursor, setCursor] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [showAll, setShowAll] = useState(false);
	const [selected, setSelected] = useState<ImageDto | null>(null);
	const [deleted, setDeleted] = useState<Set<string>>(new Set());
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
	const all = [...newImages.filter((i) => !known.has(i.id)), ...images].filter((i) => !deleted.has(i.id));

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
			{selected && <Detail img={selected} onClose={() => setSelected(null)} onDelete={() => void remove(selected)} />}
		</section>
	);
}

const FORMATS = ["URL", "Short link", "Markdown", "HTML", "BBCode"] as const;
type Format = (typeof FORMATS)[number];

function linkAs(img: ImageDto, format: Format): string {
	const name = img.filename ?? "image";
	switch (format) {
		case "URL":
			return img.url;
		case "Short link":
			return img.shareUrl;
		case "Markdown":
			return `![${name}](${img.url})`;
		case "HTML":
			return `<img src="${img.url}" alt="${name.replace(/"/g, "&quot;")}">`;
		case "BBCode":
			return `[img]${img.url}[/img]`;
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
		await navigator.clipboard.writeText(chosen.map((img) => linkAs(img, format)).join("\n"));
		setNote(`Copied ${n} link${n === 1 ? "" : "s"}`);
		setTimeout(() => setNote(null), 1500);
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

function Detail({ img, onClose, onDelete }: { img: ImageDto; onClose: () => void; onDelete: () => void }) {
	const name = img.filename ?? "image";
	const formats = FORMATS.map((f) => [f, linkAs(img, f)] as const);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	return (
		<div className="overlay" onClick={onClose}>
			<div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={name}>
				<div className="preview">
					<img src={img.url} alt={name} />
				</div>
				<div className="meta">
					<div className="title">
						<strong>{name}</strong>
						<span className="muted">
							{new Date(img.createdAt).toLocaleString()}
							{img.ownerEmail ? ` · ${img.ownerEmail}` : ""}
						</span>
					</div>
					{formats.map(([label, value]) => (
						<CopyRow key={label} label={label} value={value} />
					))}
					<div className="actions">
						<a className="ghost button" href={img.url} target="_blank" rel="noreferrer">
							Open
						</a>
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
