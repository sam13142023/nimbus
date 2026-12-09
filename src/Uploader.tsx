import { useEffect, useRef, useState } from "react";
import { api, ApiError, checkFile, formatBytes, MAX_UPLOAD_BYTES, sendToImages, type ImageDto } from "./api.ts";
import { UploadIllustration } from "./Brand.tsx";

interface Item {
	key: string;
	file: File;
	progress: number;
	status: "queued" | "uploading" | "done" | "error";
	error?: string;
}

const CONCURRENCY = 3;

/**
 * Waits between "complete" attempts while Cloudflare Images is still processing a file
 * it has received (the API answers 409). About a minute in total.
 */
const COMPLETE_RETRY_DELAYS_MS = [500, 1000, 2000, 3000, 5000, 8000, 10000, 15000, 15000];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class StillProcessing extends Error {}

async function completeWithRetry(id: string): Promise<ImageDto> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await api.completeUpload(id);
		} catch (err) {
			if (!(err instanceof ApiError && err.status === 409)) throw err;
			if (attempt >= COMPLETE_RETRY_DELAYS_MS.length) {
				throw new StillProcessing("Uploaded, but Cloudflare is still processing it. It will appear in your gallery later.");
			}
			await sleep(COMPLETE_RETRY_DELAYS_MS[attempt]);
		}
	}
}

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
		let reserved: string | null = null;
		try {
			const { id, uploadURL } = await api.createUpload(item.file.name);
			reserved = id;
			await sendToImages(uploadURL, item.file, (f) => patch(item.key, { progress: f }));
			// Images has the file now: from here on the slot is in use, so never cancel it.
			reserved = null;
			patch(item.key, { progress: 1 });
			const img = await completeWithRetry(id);
			patch(item.key, { status: "done", progress: 1 });
			onUploadedRef.current(img);
		} catch (err) {
			// The file never reached Images: give the quota slot back now rather than in 30 minutes.
			if (reserved) void api.cancelUpload(reserved).catch(() => {});
			patch(item.key, { status: "error", error: err instanceof Error ? err.message : String(err) });
		}
	};

	const addFiles = (files: Iterable<File>) => {
		if (disabled) return;
		const fresh: Item[] = [...files]
			.filter((f) => f.type.startsWith("image/"))
			.map((file) => {
				// Reject files Images would refuse before reserving a slot for them.
				const problem = checkFile(file);
				return problem
					? { key: crypto.randomUUID(), file, progress: 0, status: "error", error: problem }
					: { key: crypto.randomUUID(), file, progress: 0, status: "queued" };
			});
		if (!fresh.length) return;
		setItems((prev) => [...fresh, ...prev.filter((i) => i.status !== "done")]);
		queue.current.push(...fresh.filter((i) => i.status === "queued"));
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
						<p className="muted">JPEG, PNG, GIF, WebP, SVG and more, up to {formatBytes(MAX_UPLOAD_BYTES)} each</p>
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
							<span className="state">{it.status === "done" ? "✓" : it.status === "queued" ? "waiting" : it.status === "uploading" ? (it.progress >= 1 ? "processing" : `${Math.round(it.progress * 100)}%`) : ""}</span>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
