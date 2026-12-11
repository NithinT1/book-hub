// v2.12.1 safety fixes: chat and hub follow the same status rules, Stopped survives every path,
// translations you own are separate books, and an Open Library outage is reported as "couldn't fetch".
import { env } from "cloudflare:test";
import { createMcpHandler } from "agents/mcp/server";
import { beforeEach, describe, expect, it } from "vitest";
import { getSource, listSources, mergeSources, saveSource } from "../src/db";
import { setStatus } from "../src/library";
import { createServer } from "../src/mcp";
import { lookupBookResult } from "../src/openlibrary";

const db = env.DB;
const handler = createMcpHandler(createServer, { authContext: { props: { login: "owner" } } });
let rpc = 100;

async function tool(name: string, args: Record<string, unknown>): Promise<string> {
	const res = await handler(
		new Request("http://localhost/mcp", {
			method: "POST",
			headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
			body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name, arguments: args } }),
		}),
		env,
		{ waitUntil() {}, passThroughOnException() {} } as any,
	);
	const text = await res.text();
	const data = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5);
	return JSON.parse(data).result.content[0].text as string;
}

async function book(title: string) {
	const r = await saveSource(db, { title, authors: ["Author " + title], confirm_new: true });
	if (r.status === "possible_duplicates") throw new Error("unexpected");
	return r.source.id;
}
const row = (id: number) => db.prepare("SELECT * FROM sources WHERE id = ?").bind(id).first<any>();

beforeEach(async () => {
	for (const t of ["appearances", "requests", "notes", "editions", "source_ids", "source_aliases", "source_tags", "facts", "cards", "verdict_history", "quizzes", "discussions", "summaries", "sources", "series"]) await db.prepare(`DELETE FROM ${t}`).run();
});

describe("set_library_status from chat follows the hub's forward-only rules", () => {
	it("'I bought the Kindle too' on a finished book keeps it Finished and records the purchase", async () => {
		const id = await book("Finished Book");
		await setStatus(db, id, "own", { owned_format: "physical" });
		await setStatus(db, id, "finished", { finished_on: "2026-10-01" });
		const reply = await tool("set_library_status", { source_id: id, status: "own", bought_format: "kindle", bought_price: 300 });
		const r = await row(id);
		expect(r.library_status).toBe("finished");
		expect(r.finished_on).toBe("2026-10-01");
		expect(r.bought_format).toBe("kindle");
		expect(r.bought_price).toBe(300);
		expect(r.owned_format).toBe("both");
		expect(reply).toMatch(/stays "finished"/);
	});

	it("refuses to give away a Kindle-only book", async () => {
		const id = await book("Kindle Only");
		await setStatus(db, id, "own", { owned_format: "kindle" });
		const reply = await tool("set_library_status", { source_id: id, status: "given_away" });
		expect((await row(id)).library_status).toBe("own");
		expect(reply).toMatch(/Kindle/);
	});

	it("refuses to give away a book the user never owned", async () => {
		const id = await book("Never Owned");
		await tool("set_library_status", { source_id: id, status: "given_away" });
		expect((await row(id)).library_status).toBe("none");
	});

	it("'I bought it' with no format or price still records the bought date, like the hub", async () => {
		const id = await book("Plain Buy");
		await setStatus(db, id, "want_to_buy");
		await tool("set_library_status", { source_id: id, status: "own" });
		const r = await row(id);
		expect(r.library_status).toBe("own");
		expect(r.bought_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(r.buy_rank).toBeNull();
	});

	it("adding a book you're reading to the Buy list doesn't move it backwards", async () => {
		const id = await book("Reading Now");
		await setStatus(db, id, "reading");
		const reply = await tool("set_library_status", { source_id: id, status: "want_to_buy" });
		expect((await row(id)).library_status).toBe("reading");
		expect(reply).toMatch(/stays "reading"/);
	});

	it("an explicit correction can still move a status back", async () => {
		const id = await book("Not Really Finished");
		await setStatus(db, id, "finished", { finished_on: "2026-10-01" });
		await tool("set_library_status", { source_id: id, status: "own", correction: true });
		expect((await row(id)).library_status).toBe("own");
	});

	it("explicit choices (archive, stop, reading) still work from chat", async () => {
		const id = await book("Choices");
		await setStatus(db, id, "reading");
		await tool("set_library_status", { source_id: id, status: "stopped" });
		expect((await row(id)).library_status).toBe("stopped");
		await tool("set_library_status", { source_id: id, status: "archived", archive_reason: "not_useful" });
		expect((await row(id)).library_status).toBe("archived");
	});

	it("the hub's Give away form also refuses a Kindle-only book", async () => {
		const { exports } = await import("cloudflare:workers");
		const { createSessionCookie } = await import("../src/session");
		const BASE = "https://book-hub.example.workers.dev";
		const cookie = (await createSessionCookie("owner", env.COOKIE_ENCRYPTION_KEY)).split(";")[0];
		const id = await book("Kindle Hub");
		await setStatus(db, id, "own", { owned_format: "kindle" });
		await (exports as any).default.fetch(new Request(`${BASE}/book/${id}/give`, { method: "POST", headers: { Cookie: cookie, Origin: BASE }, body: new URLSearchParams({}) }), { redirect: "manual" });
		expect((await row(id)).library_status).toBe("own");
	});
});

describe("Stopped survives every path", () => {
	it("save_source can save a book as Stopped", async () => {
		const r = await saveSource(db, { title: "Put Down", authors: ["Someone"], library_status: "stopped" });
		if (r.status === "possible_duplicates") throw new Error("unexpected");
		expect(r.source.library_status).toBe("stopped");
	});

	it("save_source never stops a finished book", async () => {
		const id = await book("Done Already");
		await setStatus(db, id, "finished");
		await saveSource(db, { title: "Done Already", authors: ["Author Done Already"], library_status: "stopped" });
		expect((await row(id)).library_status).toBe("finished");
	});

	it("merging a Stopped duplicate keeps Stopped", async () => {
		const a = await book("Stopped Copy");
		const b = await book("Other Copy");
		await setStatus(db, a, "reading");
		await setStatus(db, a, "stopped");
		await mergeSources(db, a, b);
		expect((await getSource(db, b))!.library_status).toBe("stopped");
	});

	it("hub_status counts stopped books", async () => {
		const id = await book("Counted");
		await setStatus(db, id, "stopped");
		const status = JSON.parse(await tool("hub_status", {}));
		expect(status.stopped).toBe(1);
	});
});

describe("translations you own are separate books (decision 13 Nov)", () => {
	it("a second owned translation with the translator in the title and confirm_new becomes its own book", async () => {
		await saveSource(db, { title: "The Odyssey", authors: ["Homer"], library_status: "own", edition: { label: "Robert Fagles translation", translator: "Robert Fagles", owned: true } });
		const r = await saveSource(db, { title: "The Odyssey (Emily Wilson translation)", authors: ["Homer"], confirm_new: true, library_status: "own", edition: { label: "Emily Wilson translation", translator: "Emily Wilson", owned: true } });
		expect(r.status).toBe("created");
		expect(await listSources(db)).toHaveLength(2);
	});

	it("without confirm_new the same title still matches the existing book (no accidental duplicates)", async () => {
		await saveSource(db, { title: "The Odyssey", authors: ["Homer"] });
		const r = await saveSource(db, { title: "The Odyssey (Emily Wilson translation)", authors: ["Homer"], edition: { label: "Emily Wilson translation", translator: "Emily Wilson" } });
		expect(r.status).toBe("matched");
	});
});

describe("Open Library outage is 'couldn't fetch', not 'found nothing'", () => {
	it("reports fetch_failed when Open Library errors", async () => {
		const r = await lookupBookResult("Dune", "Frank Herbert", async () => new Response("down", { status: 503 }));
		expect(r).toEqual({ candidates: [], fetch_failed: true });
	});
	it("reports fetch_failed when the request throws (timeout or network)", async () => {
		const r = await lookupBookResult("Dune", "Frank Herbert", async () => {
			throw new DOMException("timed out", "TimeoutError");
		});
		expect(r.fetch_failed).toBe(true);
	});
	it("passes a timeout signal to every request", async () => {
		const signals: (AbortSignal | undefined | null)[] = [];
		await lookupBookResult("Dune", undefined, async (_u, init) => {
			signals.push(init?.signal);
			return Response.json({ docs: [] });
		});
		expect(signals.length).toBeGreaterThan(0);
		expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
	});
	it("a real 'nothing found' is not a failure", async () => {
		const r = await lookupBookResult("Zzzz", undefined, async () => Response.json({ docs: [] }));
		expect(r).toEqual({ candidates: [], fetch_failed: false });
	});
});
