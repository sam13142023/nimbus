export interface Me {
	id: string;
	email: string | null;
	name: string | null;
	tier: { name: string; admin: boolean };
	usage: { used: number; max: number | null };
}

export interface ImageDto {
	id: string;
	slug: string;
	filename: string | null;
	createdAt: number;
	/** Private images need an expiring link to be seen; their url and thumbUrl are signed and short-lived. */
	private: boolean;
	url: string;
	thumbUrl: string;
	/** The lasting short link /i/<slug>; null for a private image. */
	shareUrl: string | null;
	ownerEmail?: string;
}

/** An expiring link to a private image. */
export interface PrivateLink {
	token: string;
	url: string;
	createdAt: number;
	expiresAt: number;
}

export interface ApiKey {
	id: string;
	name: string;
	/** The first characters of the key, e.g. "nmb_AbCd1234". */
	prefix: string;
	createdAt: number;
	lastUsedAt: number | null;
}

export class ApiError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await fetch(path, {
		...init,
		headers: { "content-type": "application/json", ...init?.headers },
		credentials: "same-origin",
	});
	const body = (await res.json().catch(() => ({}))) as { error?: string };
	if (!res.ok) throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`);
	return body as T;
}

export const api = {
	me: () => request<Me>("/api/me"),
	listImages: (cursor: string | null, all: boolean) => {
		const q = new URLSearchParams();
		if (cursor) q.set("cursor", cursor);
		if (all) q.set("all", "1");
		return request<{ images: ImageDto[]; cursor: string | null }>(`/api/images?${q}`);
	},
	createUpload: (filename: string) => request<{ id: string; uploadURL: string }>("/api/uploads", { method: "POST", body: JSON.stringify({ filename }) }),
	cancelUpload: (id: string) => request<{ ok: true }>(`/api/uploads/${encodeURIComponent(id)}`, { method: "DELETE" }),
	completeUpload: (id: string) => request<ImageDto>(`/api/uploads/${encodeURIComponent(id)}/complete`, { method: "POST" }),
	deleteImage: (id: string) => request<{ ok: true }>(`/api/images/${encodeURIComponent(id)}`, { method: "DELETE" }),
	deleteImages: (ids: string[]) =>
		request<{ deleted: string[]; failed: string[]; notFound: string[] }>("/api/images/bulk-delete", { method: "POST", body: JSON.stringify({ ids }) }),
	setPrivate: (id: string, value: boolean) =>
		request<ImageDto>(`/api/images/${encodeURIComponent(id)}/privacy`, { method: "POST", body: JSON.stringify({ private: value }) }),
	listLinks: (id: string) => request<{ links: PrivateLink[] }>(`/api/images/${encodeURIComponent(id)}/links`),
	createLink: (id: string, expiresIn: number) =>
		request<PrivateLink>(`/api/images/${encodeURIComponent(id)}/links`, { method: "POST", body: JSON.stringify({ expiresIn }) }),
	revokeLink: (id: string, token: string) =>
		request<{ ok: true }>(`/api/images/${encodeURIComponent(id)}/links/${encodeURIComponent(token)}`, { method: "DELETE" }),
	listKeys: () => request<{ keys: ApiKey[] }>("/api/keys"),
	createKey: (name: string) => request<ApiKey & { key: string }>("/api/keys", { method: "POST", body: JSON.stringify({ name }) }),
	revokeKey: (id: string) => request<{ ok: true }>(`/api/keys/${encodeURIComponent(id)}`, { method: "DELETE" }),
	logout: () => request<{ ok: true }>("/auth/logout", { method: "POST" }),
};

/**
 * Cloudflare Images rejects hosted uploads over 10 MB. The docs don't say MB or MiB,
 * so use the smaller reading: a file that passes here always passes there.
 * https://developers.cloudflare.com/images/get-started/limits/
 */
export const MAX_UPLOAD_BYTES = 10 * 1000 * 1000;

export function formatBytes(n: number): string {
	if (n < 1000) return `${n} B`;
	if (n < 1000 * 1000) return `${(n / 1000).toFixed(0)} KB`;
	return `${(n / 1000 / 1000).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** Why the browser won't send this file, or null if it's fine to try. */
export function checkFile(file: File): string | null {
	if (file.size === 0) return "File is empty";
	if (file.size > MAX_UPLOAD_BYTES) return `Too large (${formatBytes(file.size)}). The limit is ${formatBytes(MAX_UPLOAD_BYTES)}.`;
	return null;
}

/** Upload a file to a Direct Creator Upload URL with progress reporting. */
export function sendToImages(uploadURL: string, file: File, onProgress: (fraction: number) => void): Promise<void> {
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open("POST", uploadURL);
		xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
		xhr.onload = () => {
			if (xhr.status >= 200 && xhr.status < 300) return resolve();
			let msg = `Upload failed (${xhr.status})`;
			try {
				const body = JSON.parse(xhr.responseText) as { errors?: { message: string }[] };
				if (body.errors?.[0]?.message) msg = body.errors[0].message;
			} catch {
				/* not JSON */
			}
			reject(new Error(msg));
		};
		xhr.onerror = () => reject(new Error("Network error while uploading"));
		const form = new FormData();
		form.append("file", file);
		xhr.send(form);
	});
}
