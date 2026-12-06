import { useEffect, useRef, useState } from "react";
import { api, sendToImages, type ImageDto } from "./api.ts";
import { UploadIllustration } from "./Brand.tsx";

interface Item {
	key: string;
	file: File;
	progress: number;
	status: "queued" | "uploading" | "done" | "error";
	error?: string;
}

const CONCURRENCY = 3;

export function Uploader({ disabled, onUploaded }: { disabled: boolean; onUploaded: (img: ImageDto) => void }) {
	const [items, setItems] = useState<Item[]>([]);
	const [dragging, setDragging] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const active = useRef(0);
	const queue = useRef<Item[]>([]);
	const onUploadedRef = useRef(onUploaded);
	useEffect(() => {
		onUploadedRef.current = onUploaded;
	}, [onUploaded]);

	const patch = (key: string, p: Partial<Item>) => setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...p } : it)));

	const pump = () => {
		while (active.current < CONCURRENCY && queue.current.length) {
			const item = queue.current.shift()!;
			active.current++;
			void run(item).finally(() => {
				active.current--;
				pump();
			});
		}
	};

	const run = async (item: Item) => {
		patch(item.key, { status: "uploading" });
		try {
			const { id, uploadURL } = await api.createUpload(item.file.name);
			await sendToImages(uploadURL, item.file, (f) => patch(item.key, { progress: f }));
			const img = await api.completeUpload(id);
			patch(item.key, { status: "done", progress: 1 });
			onUploadedRef.current(img);
		} catch (err) {
			patch(item.key, { status: "error", error: err instanceof Error ? err.message : String(err) });
		}
	};

	const addFiles = (files: Iterable<File>) => {
		if (disabled) return;
		const fresh = [...files]
			.filter((f) => f.type.startsWith("image/"))
			.map((file) => ({ key: crypto.randomUUID(), file, progress: 0, status: "queued" as const }));
		if (!fresh.length) return;
		setItems((prev) => [...fresh, ...prev.filter((i) => i.status !== "done")]);
		queue.current.push(...fresh);
		pump();
	};

	// Paste images from the clipboard anywhere on the page.
	const addFilesRef = useRef(addFiles);
	useEffect(() => {
		addFilesRef.current = addFiles;
	});
	useEffect(() => {
		const onPaste = (e: ClipboardEvent) => {
			const files = [...(e.clipboardData?.files ?? [])];
			if (files.length) {
				e.preventDefault();
				addFilesRef.current(files);
			}
		};
		window.addEventListener("paste", onPaste);
		return () => window.removeEventListener("paste", onPaste);
	}, []);

	return (
		<section className="uploader">
			<div
				className={`dropzone${dragging ? " dragging" : ""}${disabled ? " disabled" : ""}`}
				onClick={() => !disabled && inputRef.current?.click()}
				onDragOver={(e) => {
					e.preventDefault();
					setDragging(true);
				}}
				onDragLeave={() => setDragging(false)}
				onDrop={(e) => {
					e.preventDefault();
					setDragging(false);
					addFiles(e.dataTransfer.files);
				}}
				role="button"
				tabIndex={0}
				onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
			>
				{disabled ? (
					<p>You've reached your image limit. Delete some images to upload more.</p>
				) : (
					<>
						<UploadIllustration className="dropzone-art" />
						<p className="lead">Drop images here, paste, or click to choose</p>
						<p className="muted">JPEG, PNG, GIF, WebP, SVG and more</p>
					</>
				)}
				<input
					ref={inputRef}
					type="file"
					accept="image/*"
					multiple
					hidden
					onChange={(e) => {
						addFiles(e.target.files ?? []);
						e.target.value = "";
					}}
				/>
			</div>
			{items.length > 0 && (
				<ul className="queue">
					{items.map((it) => (
						<li key={it.key} className={it.status}>
							<span className="name">{it.file.name}</span>
							{it.status === "error" ? (
								<span className="err">{it.error}</span>
							) : (
								<span className="bar">
									<span style={{ width: `${Math.round(it.progress * 100)}%` }} />
								</span>
							)}
							<span className="state">{it.status === "done" ? "✓" : it.status === "queued" ? "waiting" : it.status === "uploading" ? `${Math.round(it.progress * 100)}%` : ""}</span>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
