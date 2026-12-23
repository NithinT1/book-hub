// v2.12.1 engineering safety: sign-in rate limit, security headers, structured logs without personal content.
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { describe, expect, it, vi } from "vitest";
import { saveSource } from "../src/db";
import { createServer } from "../src/mcp";
import { createSessionCookie } from "../src/session";

const worker = (exports as any).default;
const BASE = "https://book-hub.example.workers.dev";

describe("public sign-in endpoints", () => {
	it("refuses a flood of registrations from one address", async () => {
		const register = () =>
			worker.fetch(
				new Request(`${BASE}/register`, { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" }, body: JSON.stringify({ redirect_uris: ["https://example.com/cb"], client_name: "x" }) }),
			);
		const codes: number[] = [];
		for (let i = 0; i < 30; i++) codes.push((await register()).status);
		expect(codes.slice(0, 5).every((c) => c !== 429)).toBe(true);
		expect(codes).toContain(429);
	});
});

describe("hub pages", () => {
	it("send security headers: no framing, no outside scripts, forms only to the hub", async () => {
		const cookie = (await createSessionCookie("owner", env.COOKIE_ENCRYPTION_KEY)).split(";")[0];
		const res = await worker.fetch(new Request(`${BASE}/`, { headers: { Cookie: cookie } }));
		expect(res.status).toBe(200);
		const csp = res.headers.get("Content-Security-Policy")!;
		expect(csp).toContain("frame-ancestors 'none'");
		expect(csp).toContain("form-action 'self'");
		expect(csp).toContain("img-src 'self' https: data:"); // summaries keep their web images
		expect(res.headers.get("X-Frame-Options")).toBe("DENY");
		expect(res.headers.get("Referrer-Policy")).toBe("same-origin"); // no-referrer would break every form (Origin: null)
	});
});

describe("every other page", () => {
	it("gets the security headers too (signed-out, /api, sign-in errors)", async () => {
		for (const path of ["/signed-out", "/api/export.md", "/token"]) {
			const res = await worker.fetch(new Request(`${BASE}${path}`));
			expect(res.headers.get("X-Frame-Options"), path).toBe("DENY");
			expect(res.headers.get("X-Content-Type-Options"), path).toBe("nosniff");
			expect(res.headers.get("Content-Security-Policy"), path).toContain("frame-ancestors 'none'");
		}
	});
});

describe("logs", () => {
	it("write one line per tool call with no titles or other personal content", async () => {
		await saveSource(env.DB, { title: "A Very Private Title", authors: ["Secret Author"], confirm_new: true });
		const spy = vi.spyOn(console, "log");
		const handler = createMcpHandler(createServer, { authContext: { props: { login: "owner" } } });
		await handler(
			new Request("http://localhost/mcp", {
				method: "POST",
				headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_library", arguments: { query: "Private" } } }),
			}),
			env,
			{ waitUntil() {}, passThroughOnException() {} } as any,
		).then((r: Response) => r.text());
		const lines = spy.mock.calls.map((c) => String(c[0]));
		spy.mockRestore();
		const line = lines.find((l) => l.includes('"event":"tool"'));
		expect(JSON.parse(line!)).toMatchObject({ event: "tool", tool: "search_library", ok: true });
		expect(lines.join("\n")).not.toMatch(/Private|Secret/);
	});
});
