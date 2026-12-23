// `npm run deploy`: publish the hub, then bring the database tables up to date.
// Uses wrangler.local.jsonc if present (your own resource ids, kept out of git), else wrangler.jsonc, where
// Cloudflare creates the database and storage automatically on the first deploy.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const config = existsSync("wrangler.local.jsonc") ? "wrangler.local.jsonc" : "wrangler.jsonc";
console.log(`Using ${config}`);
// The sign-in rate limit is a setting in the config; without it the hub runs unprotected, so stop and say how to fix it.
if (!/"ratelimits"\s*:/.test(readFileSync(config, "utf8"))) {
	console.error(`${config} has no "ratelimits" setting, so sign-in would have no rate limit. Copy the "ratelimits" line from wrangler.jsonc into ${config}, then deploy again.`);
	process.exit(1);
}
const run = (...args) => execFileSync("npx", ["wrangler", ...args, "--config", config], { stdio: "inherit", shell: process.platform === "win32" });
run("deploy");
run("d1", "migrations", "apply", "DB", "--remote");
