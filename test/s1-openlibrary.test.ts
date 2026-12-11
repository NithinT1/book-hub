// v2.12.1: an Open Library outage is reported as "couldn't fetch", never as "found nothing"; every call has a timeout.
import { describe, expect, it } from "vitest";
import { lookupBookResult } from "../src/openlibrary";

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
