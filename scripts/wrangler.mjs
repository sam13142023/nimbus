#!/usr/bin/env node
// Runs Wrangler with wrangler.local.jsonc when it exists, otherwise wrangler.jsonc.
// Usage: npm run wrangler -- <wrangler arguments>
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const config = existsSync("wrangler.local.jsonc") ? "wrangler.local.jsonc" : "wrangler.jsonc";
const result = spawnSync("npx", ["wrangler", ...process.argv.slice(2), "--config", config], {
	stdio: "inherit",
	shell: process.platform === "win32",
});
process.exit(result.status ?? 1);
