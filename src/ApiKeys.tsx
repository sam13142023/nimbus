import { useEffect, useState } from "react";
import { api, type ApiKey } from "./api.ts";
import { CopyRow } from "./Gallery.tsx";

type Tool = "sharex" | "picgo" | "typora";
const PLACEHOLDER = "YOUR_API_KEY";

/** Dialog to create and revoke API keys, with setup steps for ShareX, PicGo and Typora. */
export function ApiKeys({ onClose }: { onClose: () => void }) {
	const [keys, setKeys] = useState<ApiKey[] | null>(null);
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [fresh, setFresh] = useState<(ApiKey & { key: string }) | null>(null);
	const [tool, setTool] = useState<Tool>("sharex");

	useEffect(() => {
		let live = true;
		api.listKeys().then(
			(res) => live && setKeys(res.keys),
			(err: Error) => live && setError(err.message),
		);
		return () => {
			live = false;
		};
	}, []);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	const create = async (e: React.FormEvent) => {
		e.preventDefault();
		setBusy(true);
		setError(null);
		try {
			const created = await api.createKey(name.trim());
			setFresh(created);
			setKeys((prev) => [created, ...(prev ?? [])]);
			setName("");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const revoke = async (k: ApiKey) => {
		if (!confirm(`Revoke "${k.name}"? Apps using this key will stop uploading.`)) return;
		setError(null);
		try {
			await api.revokeKey(k.id);
			setKeys((prev) => (prev ?? []).filter((x) => x.id !== k.id));
			if (fresh?.id === k.id) setFresh(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	return (
		<div className="overlay" onClick={onClose}>
			<div className="dialog keys-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="API keys">
				<div className="keys-head">
					<h2>API keys</h2>
					<button className="ghost" onClick={onClose}>
						Close
					</button>
				</div>
				<p className="muted">
					Upload from ShareX, PicGo, Typora and other apps with a personal API key. A key can only upload to your account. It can't list or delete your images.
				</p>

				<form className="key-create" onSubmit={create}>
					<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. ShareX on my laptop" maxLength={60} aria-label="Key name" />
					<button type="submit" disabled={busy}>
						{busy ? "Creating…" : "Create key"}
					</button>
				</form>
				{error && <p className="key-error">{error}</p>}

				{fresh && (
					<div className="key-reveal">
						<strong>Copy your new key now. You won't be able to see it again.</strong>
						<CopyRow label={fresh.name} value={fresh.key} />
					</div>
				)}

				<section className="key-setup">
					<div className="tabs" role="tablist">
						{(
							[
								["sharex", "ShareX"],
								["picgo", "PicGo"],
								["typora", "Typora"],
							] as [Tool, string][]
						).map(([id, label]) => (
							<button key={id} role="tab" aria-selected={tool === id} className={tool === id ? "tab active" : "tab"} onClick={() => setTool(id)}>
								{label}
							</button>
						))}
					</div>
					<Setup tool={tool} apiKey={fresh?.key ?? null} />
				</section>

				<section>
					<h3>Your keys</h3>
					{keys === null && !error && <p className="muted">Loading…</p>}
					{keys?.length === 0 && <p className="muted">No keys yet.</p>}
					{keys && keys.length > 0 && (
						<ul className="key-list">
							{keys.map((k) => (
								<li key={k.id}>
									<div className="key-info">
										<strong>{k.name}</strong>
										<span className="muted">
											<code>{k.prefix}…</code> · created {new Date(k.createdAt).toLocaleDateString()} ·{" "}
											{k.lastUsedAt ? `last used ${new Date(k.lastUsedAt).toLocaleString()}` : "never used"}
										</span>
									</div>
									<button className="ghost danger-text" onClick={() => void revoke(k)}>
										Revoke
									</button>
								</li>
							))}
						</ul>
					)}
				</section>
			</div>
		</div>
	);
}

function Setup({ tool, apiKey }: { tool: Tool; apiKey: string | null }) {
	const key = apiKey ?? PLACEHOLDER;
	const endpoint = `${location.origin}/api/v1/upload`;
	const hint = !apiKey && <p className="muted">Create a key above and it will be filled in here. Until then, replace {PLACEHOLDER} with your key.</p>;

	if (tool === "sharex") {
		const download = () => {
			const config = {
				Version: "17.0.0",
				Name: `Nimbus (${location.host})`,
				DestinationType: "ImageUploader",
				RequestMethod: "POST",
				RequestURL: endpoint,
				Headers: { Authorization: `Bearer ${key}` },
				Body: "MultipartFormData",
				FileFormName: "file",
				URL: "{json:url}",
				ThumbnailURL: "{json:thumbUrl}",
				ErrorMessage: "{json:error}",
			};
			const a = document.createElement("a");
			a.href = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2)], { type: "application/json" }));
			a.download = "nimbus.sxcu";
			a.click();
			setTimeout(() => URL.revokeObjectURL(a.href), 1000);
		};
		return (
			<div className="setup">
				<p>Download the uploader file and open it. ShareX adds Nimbus as a custom image uploader and asks whether to make it your default.</p>
				{hint}
				<div className="actions">
					<button onClick={download}>Download nimbus.sxcu</button>
				</div>
			</div>
		);
	}

	if (tool === "picgo") {
		return (
			<div className="setup">
				<p>
					In PicGo, open <b>Plugins</b>, install <b>web-uploader</b>, then set up its image host (自定义Web图床) with these values:
				</p>
				{hint}
				<CopyRow label="url" value={endpoint} />
				<CopyRow label="paramName" value="file" />
				<CopyRow label="jsonPath" value="url" />
				<CopyRow label="customHeader" value={JSON.stringify({ Authorization: `Bearer ${key}` })} />
				<p className="muted">Leave customBody empty. Typora can upload through PicGo too: choose PicGo in Typora's image settings.</p>
			</div>
		);
	}

	const command = `sh -c 'for f; do curl -fsS -H "Authorization: Bearer ${key}" -F "file=@$f" "${endpoint}?format=url" || exit 1; done' nimbus`;
	return (
		<div className="setup">
			<p>
				In Typora, open <b>Preferences → Image</b>, set <b>Image Uploader</b> to <b>Custom Command</b>, and paste this command. It works on macOS and Linux. On Windows, set up PicGo
				and choose PicGo instead.
			</p>
			{hint}
			<CopyRow label="Command" value={command} />
			<p className="muted">Click Test Uploader in Typora to check it.</p>
		</div>
	);
}
