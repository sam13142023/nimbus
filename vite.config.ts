import { existsSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

// Keep your real settings in wrangler.local.jsonc (git-ignored) and the public template in
// wrangler.jsonc. When the local file exists, dev, build and deploy all use it.
const configPath = existsSync("wrangler.local.jsonc") ? "wrangler.local.jsonc" : "wrangler.jsonc";

export default defineConfig({
	plugins: [react(), cloudflare({ configPath })],
});
