import { useCallback, useEffect, useState } from "react";
import { api, type ImageDto } from "./api.ts";
import { EmptyGalleryIllustration } from "./Brand.tsx";

export function Gallery({ admin, newImages, onDeleted }: { admin: boolean; newImages: ImageDto[]; onDeleted: () => void }) {
	const [images, setImages] = useState<ImageDto[]>([]);
	const [cursor, setCursor] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [showAll, setShowAll] = useState(false);
	const [selected, setSelected] = useState<ImageDto | null>(null);
	const [deleted, setDeleted] = useState<Set<string>>(new Set());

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

	return (
		<section className="gallery">
			<div className="gallery-head">
				<h2>{showAll ? "All images" : "Your images"}</h2>
				{admin && (
					<label className="toggle">
						<input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show everyone's
					</label>
				)}
			</div>
			{all.length === 0 && !loading && (
				<div className="empty">
					<EmptyGalleryIllustration />
					<p className="muted">No images yet. Upload one above.</p>
				</div>
			)}
			<div className="grid">
				{all.map((img) => (
					<button key={img.id} className="tile" onClick={() => setSelected(img)} title={img.filename ?? img.id}>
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
			{selected && <Detail img={selected} onClose={() => setSelected(null)} onDelete={() => void remove(selected)} />}
		</section>
	);
}

function Detail({ img, onClose, onDelete }: { img: ImageDto; onClose: () => void; onDelete: () => void }) {
	const name = img.filename ?? "image";
	const formats: [string, string][] = [
		["URL", img.url],
		["Short link", img.shareUrl],
		["Markdown", `![${name}](${img.url})`],
		["HTML", `<img src="${img.url}" alt="${name.replace(/"/g, "&quot;")}">`],
		["BBCode", `[img]${img.url}[/img]`],
	];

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
