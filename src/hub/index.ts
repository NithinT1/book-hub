// Hub website: server-rendered pages, no framework. One file per area; this one wires them up behind sign-in.

import { Hono } from "hono";
import { clearSessionCookie, isOwner, readSession } from "../session";
import { book } from "./book";
import { lists } from "./lists";
import { more } from "./more";
import { notes } from "./notes";
import { notices } from "./notices";
import { newNoticeCount } from "../notices";
import { getSetting } from "../db";
import { isAiApp, page, type HubEnv } from "./ui";

export const hub = new Hono<HubEnv>();

// A second safety layer on every hub page. Scripts and styles are inline (no build step), so they stay allowed;
// everything else is locked down: no outside scripts, no plugins, the hub can't be framed by another site,
// forms only post to the hub. Images may come from any https address because summaries use web images (13 Nov),
// and each image is sent without a referrer (referrerpolicy on the img) so its site can't see which hub page loaded it.
export const SECURITY_HEADERS: Record<string, string> = {
	"Content-Security-Policy": [
		"default-src 'self'",
		"script-src 'self' 'unsafe-inline'",
		"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
		"font-src 'self' https://fonts.gstatic.com",
		"img-src 'self' https: data:",
		"connect-src 'self'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	].join("; "),
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "same-origin", // not "no-referrer": that makes browsers send Origin: null on form posts, which the hub refuses
	"X-Frame-Options": "DENY",
};

hub.use("*", async (c, next) => {
	await next();
	for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.res.headers.set(name, value);
});

hub.use("*", async (c, next) => {
	const login = await readSession(c.req.raw, c.env.COOKIE_ENCRYPTION_KEY);
	if (!isOwner(login, c.env.OWNER_GITHUB_LOGIN)) return c.redirect("/login");
	// Forms only work from the hub itself (cookies are SameSite=Lax too; this is a second lock).
	if (c.req.method === "POST") {
		const origin = c.req.header("Origin");
		if (origin && origin !== new URL(c.req.url).origin) return c.text("Forbidden", 403);
	}
	c.set("login", login!);
	const ai = await getSetting(c.env.DB, "ai_app");
	if (isAiApp(ai)) c.set("aiApp", ai);
	if (c.req.method === "GET") c.set("noticeCount", await newNoticeCount(c.env.DB));
	await next();
});

hub.get("/logout", () => new Response(null, { status: 302, headers: { Location: "/signed-out", "Set-Cookie": clearSessionCookie() } }));

hub.route("/", lists);
hub.route("/", book);
hub.route("/", notes);
hub.route("/", more);
hub.route("/", notices);

export function signedOutPage() {
	return page("Signed out", `<main><h1>Book Hub</h1><p>You're signed out.</p><p><a class="btn" href="/login">Sign in with GitHub</a></p></main>`);
}
