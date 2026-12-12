// v2.12.1: every everyday action works from each place you can do it (hub page and Claude chat),
// and both places end in the same state.
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { beforeEach, describe, expect, it } from "vitest";
import { saveSource } from "../src/db";
import { setStatus } from "../src/library";
import { createServer } from "../src/mcp";
import { listNotices, newNoticeCount } from "../src/notices";
import { createSessionCookie } from "../src/session";

const db = env.DB;
const worker = (exports as any).default;
const BASE = "https://book-hub.example.workers.dev";
const handler = createMcpHandler(createServer, { authContext: { props: { login: "owner" } } });
let cookie = "";
let rpc = 500;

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
const post = (path: string, fields: Record<string, string> = {}) =>
	worker.fetch(new Request(BASE + path, { method: "POST", headers: { Cookie: cookie, Origin: BASE }, body: new URLSearchParams(fields) }), { redirect: "manual" });
async function book(title: string, status?: string) {
	const r = await saveSource(db, { title, authors: ["Author " + title], confirm_new: true });
	if (r.status === "possible_duplicates") throw new Error("unexpected");
	if (status) await setStatus(db, r.source.id, status);
	return r.source.id;
}
const row = (id: number) => db.prepare("SELECT * FROM sources WHERE id = ?").bind(id).first<any>();

beforeEach(async () => {
	cookie = (await createSessionCookie("owner", env.COOKIE_ENCRYPTION_KEY)).split(";")[0];
	for (const t of ["appearances", "requests", "notes", "editions", "source_ids", "source_aliases", "source_tags", "facts", "cards", "verdict_history", "quizzes", "discussions", "summaries", "sources", "series", "feedback"]) await db.prepare(`DELETE FROM ${t}`).run();
	await db.prepare("DELETE FROM settings WHERE key LIKE 'notice%'").run();
});

describe("same action, same result: hub and chat", () => {
	it("a note → Reading (hub form and add_note)", async () => {
		const a = await book("Note Hub", "own");
		const b = await book("Note Chat", "own");
		await post(`/book/${a}/notes`, { text: "hub note" });
		await tool("add_note", { source_id: b, text: "chat note" });
		expect((await row(a)).library_status).toBe("reading");
		expect((await row(b)).library_status).toBe("reading");
	});

	it("a review → Finished with the rating (hub form and save_review)", async () => {
		const a = await book("Review Hub", "reading");
		const b = await book("Review Chat", "reading");
		await post(`/book/${a}/review`, { r_takeaways: "good", rating: "8", finished: "1" });
		await tool("save_review", { source_id: b, body: "good", rating: 8 });
		for (const id of [a, b]) {
			const r = await row(id);
			expect(r.library_status).toBe("finished");
			expect(r.rating).toBe(8);
		}
	});

	it("bought → On shelf with the purchase (hub form and set_library_status)", async () => {
		const a = await book("Buy Hub", "want_to_buy");
		const b = await book("Buy Chat", "want_to_buy");
		await post(`/book/${a}/bought`, { format: "kindle", price: "300" });
		await tool("set_library_status", { source_id: b, status: "own", bought_format: "kindle", bought_price: 300 });
		for (const id of [a, b]) {
			const r = await row(id);
			expect(r.library_status).toBe("own");
			expect([r.bought_format, r.bought_price, r.owned_format]).toEqual(["kindle", 300, "kindle"]);
			expect(r.buy_rank).toBeNull();
		}
	});

	it("give away → Given away (hub form and set_library_status)", async () => {
		const a = await book("Give Hub", "own");
		const b = await book("Give Chat", "own");
		await post(`/book/${a}/give`, { price: "50" });
		await tool("set_library_status", { source_id: b, status: "given_away", given_price: 50 });
		for (const id of [a, b]) expect((await row(id)).library_status).toBe("given_away");
	});

	it("archive → Archived with the reason (hub form and set_library_status)", async () => {
		const a = await book("Archive Hub", "own");
		const b = await book("Archive Chat", "own");
		await post(`/book/${a}/archive`, { reason: "read_via_summary" });
		await tool("set_library_status", { source_id: b, status: "archived", archive_reason: "read_via_summary" });
		for (const id of [a, b]) expect([(await row(id)).library_status, (await row(id)).archive_reason]).toEqual(["archived", "read_via_summary"]);
	});

	it("stop → Stopped and unpinned; a note resumes it (hub)", async () => {
		const a = await book("Stop Hub", "reading");
		await post(`/book/${a}/pin`);
		expect((await row(a)).pin_rank).toBe(1);
		await post(`/book/${a}/review`, { stop: "1" });
		expect((await row(a)).library_status).toBe("stopped");
		expect((await row(a)).pin_rank).toBeNull();
		await post(`/book/${a}/notes`, { text: "back to it" });
		expect((await row(a)).library_status).toBe("reading");
	});
});

describe("quiz: save progress, resume from the bell, finish", () => {
	it("a partial quiz shows in the bell; the final result replaces it and locks the Verdict", async () => {
		const id = await book("Quiz Book", "own");
		await tool("save_quiz", { source_id: id, score: 3, partial: true, ideas: [{ idea: "One", result: "new" }] });
		await tool("save_quiz", { source_id: id, score: 3.5, partial: true, ideas: [{ idea: "One", result: "new" }, { idea: "Two", result: "held" }] });
		const open = (await listNotices(db)).filter((n) => n.kind === "quiz");
		expect(open).toHaveLength(1); // one in-progress record per book, updated after every answer
		expect(open[0].detail).toBe("2|3.5");
		await tool("save_quiz", { source_id: id, score: 4, outcome: "keep", verdict: "read", ideas: [{ idea: "One", result: "new" }, { idea: "Two", result: "held" }] });
		expect((await listNotices(db)).filter((n) => n.kind === "quiz")).toHaveLength(0);
		expect([(await row(id)).verdict, (await row(id)).verdict_by]).toEqual(["read", "quiz"]);
		expect((await row(id)).library_status).toBe("own"); // a quiz never changes status
	});
});

describe("feedback: add, resolve, reopen; the bell counts it", () => {
	it("works from the hub and from chat", async () => {
		await post("/feedback", { text: "hub feedback" });
		await tool("save_feedback", { text: "chat feedback" });
		const open = await db.prepare("SELECT id, status FROM feedback ORDER BY id").all<{ id: number; status: string }>();
		expect(open.results.map((f) => f.status)).toEqual(["open", "open"]);
		expect((await listNotices(db)).find((n) => n.kind === "feedback")?.title).toBe("2 open feedback items");
		expect(await newNoticeCount(db)).toBe(1);

		const first = open.results[0].id;
		await post(`/feedback/${first}/resolve`, { resolution: "fixed" });
		expect((await db.prepare("SELECT status, resolution FROM feedback WHERE id = ?").bind(first).first())).toMatchObject({ status: "resolved", resolution: "fixed" });
		expect((await listNotices(db)).find((n) => n.kind === "feedback")?.title).toBe("1 open feedback item");

		await post(`/feedback/${first}/reopen`);
		expect((await db.prepare("SELECT status FROM feedback WHERE id = ?").bind(first).first<{ status: string }>())!.status).toBe("open");
	});
});

describe("pins from the hub", () => {
	it("pins up to 5, refuses a 6th with the swap page, and finishing unpins", async () => {
		const ids = [];
		for (let i = 0; i < 6; i++) ids.push(await book(`Pin ${i}`, "own"));
		for (const id of ids.slice(0, 5)) await post(`/book/${id}/pin`);
		const sixth = await post(`/book/${ids[5]}/pin`);
		expect(sixth.headers.get("Location")).toMatch(/^\/pins\/full\?book=/);
		expect((await row(ids[5])).pin_rank).toBeNull();
		await post(`/book/${ids[0]}/review`, { r_takeaways: "done", finished: "1" });
		expect((await row(ids[0])).pin_rank).toBeNull();
		expect((await row(ids[1])).pin_rank).toBe(1); // the rest close up
	});
});
