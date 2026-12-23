// Browser end-to-end check of the core hub flows, in a real (headless) Chrome against a LOCAL hub only.
// `npm run e2e` — uses the sample library. To use your own data, point E2E_DATA at a database copy:
//   E2E_DATA=~/.config/book-hub/backups/<file>.sql npm run e2e
// It never contacts your deployed hub or Cloudflare: the database lives in a throwaway folder.
// Needs Google Chrome (set CHROME to its path if it isn't in the usual place). Node 22+.
import { execFileSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.E2E_PORT ?? 8790);
const BASE = `http://localhost:${PORT}`;
const DATA = process.env.E2E_DATA || "scripts/preview-seed.sql";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEY = "e2e-local-cookie-key";
const OWNER = "e2e-owner";
const STATE = mkdtempSync(join(tmpdir(), "bh-e2e-"));
const wr = (...args) => execFileSync("npx", ["wrangler", ...args, "--local", "--persist-to", STATE], { stdio: "pipe" });

// 1. A throwaway local database with the chosen data.
const sql = readFileSync(DATA, "utf8");
if (/CREATE TABLE/.test(sql)) {
	// A full database copy (wrangler d1 export) carries its own tables, but may insert rows before a table they
	// refer to exists: create every table first, then add the rows.
	const lines = sql.split("\n");
	const creates = [];
	const rest = [];
	for (let i = 0; i < lines.length; i++) {
		if (/^CREATE TABLE/.test(lines[i])) {
			const start = i;
			while (!/\);\s*$/.test(lines[i])) i++;
			creates.push(lines.slice(start, i + 1).join("\n"));
		} else rest.push(lines[i]);
	}
	const ordered = join(STATE, "data.sql");
	writeFileSync(ordered, [...creates, ...rest].join("\n"));
	wr("d1", "execute", "book-hub", "--file", ordered, "--yes");
	wr("d1", "migrations", "apply", "book-hub");
} else {
	wr("d1", "migrations", "apply", "book-hub");
	wr("d1", "execute", "book-hub", "--file", DATA, "--yes");
}

// 2. The hub, locally, with a test owner and the local-only test connector (for quiz and summary set-up).
const vars = { COOKIE_ENCRYPTION_KEY: KEY, OWNER_GITHUB_LOGIN: OWNER, GITHUB_CLIENT_ID: "e2e", GITHUB_CLIENT_SECRET: "e2e", EXPORT_TOKEN: "e2e-export-token-0123456789", DEV_NO_AUTH: "1", MCP_RESOURCE: "", HUB_URL: "" };
const dev = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--persist-to", STATE, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { stdio: "ignore", detached: true });
let chrome;
const stop = () => {
	try { process.kill(-dev.pid); } catch {}
	try { chrome?.kill(); } catch {}
	rmSync(STATE, { recursive: true, force: true });
};
process.on("exit", stop);
// Ctrl-C or a kill: still delete the temporary copy (it can hold a copy of your real library).
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 60; i++) {
	try { if ((await fetch(`${BASE}/signed-out`)).ok) break; } catch {}
	await sleep(1000);
}

const payload = Buffer.from(JSON.stringify({ login: OWNER, exp: Date.now() + 3600_000 })).toString("base64");
const cookie = `${payload}.${createHmac("sha256", KEY).update(payload).digest("hex")}`;

// Local test connector: set up an unfinished quiz and a summary, as Claude would.
let rpc = 0;
async function tool(name, args) {
	const res = await fetch(`${BASE}/mcp-dev`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
		body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } }),
	});
	const text = await res.text();
	const data = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:")).slice(5);
	return JSON.parse(data).result.content[0].text;
}

// 3. Chrome, driven through its debugging protocol (no extra packages).
const profile = mkdtempSync(join(tmpdir(), "bh-e2e-chrome-"));
chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9339", `--user-data-dir=${profile}`, "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
let targets = [];
for (let i = 0; i < 30 && !targets.length; i++) {
	try { targets = (await (await fetch("http://127.0.0.1:9339/json")).json()).filter((t) => t.type === "page"); } catch { await sleep(500); }
}
const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = {};
const listeners = [];
const problems = []; // CSP violations, script errors, server errors
ws.onmessage = (m) => {
	const d = JSON.parse(m.data);
	if (d.id && pending[d.id]) { pending[d.id](d); delete pending[d.id]; return; }
	if (d.method === "Log.entryAdded" && /Content Security Policy|Refused to/i.test(d.params.entry.text)) problems.push(`CSP: ${d.params.entry.text.slice(0, 160)}`);
	if (d.method === "Runtime.exceptionThrown") problems.push(`Script error: ${d.params.exceptionDetails.exception?.description?.slice(0, 160) ?? d.params.exceptionDetails.text}`);
	if (d.method === "Network.responseReceived" && d.params.type === "Document" && d.params.response.status >= 500) problems.push(`Server error ${d.params.response.status} on ${d.params.response.url}`);
	for (const l of [...listeners]) l(d);
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
// Waits for the next page load; gives up after 20 s so one stuck step fails instead of hanging the run.
const nextLoad = () =>
	new Promise((resolve, reject) => {
		const l = (d) => {
			if (d.method !== "Page.loadEventFired") return;
			listeners.splice(listeners.indexOf(l), 1);
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			listeners.splice(listeners.indexOf(l), 1);
			reject(new Error("page didn't load within 20 s"));
		}, 20_000);
		listeners.push(l);
	});
await send("Page.enable");
await send("Log.enable");
await send("Runtime.enable");
await send("Network.enable");
// Signed in as the test owner: a real browser cookie (Chrome treats localhost as secure, so __Host- works).
const set = await send("Network.setCookie", { name: "__Host-hub_session", value: cookie, url: BASE + "/", path: "/", secure: true, httpOnly: true, sameSite: "Lax" });
if (!set.result?.success) throw new Error("couldn't set the sign-in cookie");
await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

async function js(expression) {
	const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
	if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? "script failed");
	return r.result.result.value;
}
async function go(path) {
	const loaded = nextLoad();
	await send("Page.navigate", { url: BASE + path });
	await loaded;
}
const text = () => js("document.body.innerText");
const path = () => js("location.pathname + location.search");
/** Fill and submit the form whose action is `action` (as a person would: real form, real button). */
async function submit(action, fields = {}) {
	const loaded = nextLoad();
	const ok = await js(`(() => {
		const f = [...document.forms].find((f) => f.getAttribute("action") === ${JSON.stringify(action)});
		if (!f) return false;
		for (const [name, value] of Object.entries(${JSON.stringify(fields)})) {
			const el = f.elements[name];
			if (!el) continue;
			if (el instanceof RadioNodeList) el.value = value;
			else if (el.type === "checkbox") el.checked = !!value;
			else el.value = value;
		}
		f.requestSubmit();
		return true;
	})()`);
	if (!ok) throw new Error(`no form for ${action} on ${await path()}`);
	await loaded;
}
async function book(bookId) {
	const data = await js(`fetch("/export.json").then((r) => r.json())`);
	return data.sources.find((s) => s.id === bookId);
}
const bookIdFromUrl = async () => Number((await path()).match(/\/book\/(\d+)/)?.[1]);
async function addBook(title, status) {
	await go(`/add?title=${encodeURIComponent(title)}&author=E2E%20Tester`);
	const forms = await js(`[...document.forms].filter((f) => f.getAttribute("action") === "/add").length`);
	// The last /add form is "Add as typed" (works even when Open Library is unreachable).
	const loaded = nextLoad();
	await js(`(() => { const f = [...document.forms].filter((f) => f.getAttribute("action") === "/add").at(-1); f.elements.status.value = ${JSON.stringify(status)}; f.requestSubmit(); })()`);
	await loaded;
	if (!(await path()).startsWith("/book/")) await submit("/add"); // "It's a different book — add it"
	if (!forms) throw new Error("no Add form");
	return bookIdFromUrl();
}

// 4. The flows. Each records pass or fail; one failure doesn't stop the rest.
const results = [];
async function check(name, fn) {
	const before = problems.length;
	try {
		await fn();
		if (problems.length > before) throw new Error(problems.slice(before).join(" | "));
		results.push([name, "pass", ""]);
	} catch (e) {
		const page = process.env.E2E_DEBUG ? ` [page: ${(await text().catch(() => "")).replace(/\s+/g, " ").slice(0, 300)}]` : "";
		results.push([name, "FAIL", String(e.message ?? e).slice(0, 200) + page]);
	}
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
let a, b, c, summaryId;

await check("Home loads", async () => {
	await go("/");
	expect((await path()) === "/", `ended on ${await path()}`);
	expect((await text()).length > 100, "home is empty");
});
await check("Add a book to the Buy list", async () => {
	a = await addBook("E2E Journey Book", "want_to_buy");
	expect(a > 0, "no book page after adding");
	expect((await book(a)).library_status === "want_to_buy", `status ${(await book(a)).library_status}`);
	await go("/buy");
	expect((await text()).includes("E2E Journey Book"), "not on the Buy list page");
});
await check("Buy → Bought (second-hand, with price)", async () => {
	await go(`/book/${a}/bought`);
	await submit(`/book/${a}/bought`, { format: "second_hand", price: "250" });
	const s = await book(a);
	expect(s.library_status === "own", `status ${s.library_status}`);
	expect(s.bought_price === 250 && s.bought_format === "second_hand", "purchase not recorded");
});
await check("Start reading: a note moves it to Reading", async () => {
	await go(`/book/${a}`);
	await submit(`/book/${a}/notes`, { text: "E2E note: chapter one" });
	expect((await book(a)).library_status === "reading", `status ${(await book(a)).library_status}`);
	expect((await text()).includes("E2E note: chapter one"), "note not shown");
});
await check("Stop reading, then resume with a note", async () => {
	await go(`/book/${a}?stop=1`);
	await submit(`/book/${a}/review`, { rating: "5" });
	expect((await book(a)).library_status === "stopped", `after stop: ${(await book(a)).library_status}`);
	await go(`/book/${a}`);
	await submit(`/book/${a}/notes`, { text: "E2E note: picked it up again" });
	expect((await book(a)).library_status === "reading", `after resume: ${(await book(a)).library_status}`);
});
await check("Finish with a review", async () => {
	await go(`/book/${a}`);
	const field = await js(`[...document.forms].find((f) => f.getAttribute("action") === "/book/${a}/review")?.querySelector("textarea")?.name`);
	await submit(`/book/${a}/review`, { rating: "8", finished: true, [field]: "E2E review: worth it" });
	const s = await book(a);
	expect(s.library_status === "finished", `status ${s.library_status}`);
	expect(s.rating === 8, `rating ${s.rating}`);
});
await check("Archive a book", async () => {
	b = await addBook("E2E Archive Book", "own");
	await go(`/book/${b}/archive`);
	await submit(`/book/${b}/archive`, { reason: "not_useful" });
	expect((await book(b)).library_status === "archived", `status ${(await book(b)).library_status}`);
});
await check("Pin a shelf book", async () => {
	c = await addBook("E2E Pin Book", "own");
	await js(`fetch("/export.json").then((r) => r.json()).then((d) => d.sources.filter((s) => s.pin_rank != null).length)`).then(async (pinned) => {
		if (pinned >= 5) { // make room, like a person would
			const first = (await js(`fetch("/export.json").then((r) => r.json())`)).sources.find((s) => s.pin_rank != null).id;
			await go(`/book/${first}`);
			await submit(`/book/${first}/unpin`);
		}
	});
	await go(`/book/${c}`);
	await submit(`/book/${c}/pin`);
	expect((await book(c)).pin_rank != null, "not pinned");
	await go("/shelf");
	expect((await text()).includes("E2E Pin Book"), "not on My shelf");
});
await check("Unfinished quiz shows in the bell and opens", async () => {
	await tool("save_quiz", { source_id: c, score: 4, partial: true, ideas: [{ idea: "E2E idea", core: true, result: "new" }] });
	await go("/notifications");
	const t = await text();
	expect(t.includes("E2E Pin Book"), "quiz not listed in notifications");
});
await check("Search finds a book", async () => {
	await go("/search?q=E2E%20Journey");
	expect((await text()).includes("E2E Journey Book"), "not found");
});
await check("Bell panel opens on a laptop and lists the quiz", async () => {
	await go("/discover");
	await js(`document.querySelector(".bell-button").click()`);
	await sleep(1500);
	const panel = await js(`(() => { const p = document.querySelector(".bell-pop"); return p && !p.hidden ? p.innerText : null; })()`);
	expect(panel !== null, "panel didn't open");
	expect(!/Loading/.test(panel) && panel.includes("E2E Pin Book"), `panel shows: ${String(panel).slice(0, 120)}`);
});
await check("Search opens from the top bar", async () => {
	await go("/shelf");
	await js(`document.querySelector(".search-button").click()`);
	await sleep(300);
	expect(await js(`(() => { const f = document.querySelector(".searchbar"); return !!f && !f.hidden && getComputedStyle(f).display !== "none"; })()`), "search field didn't open");
});
await check("Settings: currency saves", async () => {
	await go("/settings");
	await submit("/settings/currency", { currency: "INR" });
	await go("/settings");
	const v = await js(`(() => { const f = [...document.forms].find((f) => f.getAttribute("action") === "/settings/currency"); const el = f.elements.currency; return el instanceof RadioNodeList ? el.value : el.value; })()`);
	expect(v === "INR", `currency is ${v}`);
});
await check("Summary reader opens, with a web image", async () => {
	const saved = await tool("save_summary", { source_id: a, body: "# E2E Summary\n\n## Part one\n\nSome text.\n\n![A web picture](https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg)\n\n## Part two\n\nMore text." });
	summaryId = Number(saved.match(/summary #(\d+)/)?.[1]);
	await go(`/summary/${summaryId}`);
	const t = await text();
	expect(t.includes("Part one") && t.includes("Part two"), "summary text missing");
	expect(await js(`!!document.querySelector('img[src^="https://upload.wikimedia.org"]')`), "web image not in the page");
});

ws.close();
console.log("\nBook Hub browser checks (local)\n");
for (const [name, r, why] of results) console.log(`${r === "pass" ? "✓" : "✗"} ${name}${why ? ` — ${why}` : ""}`);
const failed = results.filter(([, r]) => r !== "pass").length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
rmSync(profile, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
