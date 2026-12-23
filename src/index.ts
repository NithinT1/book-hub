import { env } from "cloudflare:workers";
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { Hono } from "hono";
import { api } from "./api";
import { auth, type Bindings } from "./auth";
import { hub, signedOutPage, SECURITY_HEADERS } from "./hub";
import { createServer } from "./mcp";

const mcpHandler = createMcpHandler(createServer);

// Everything that isn't the connector: sign-in routes first (public), then the hub (owner only).
const app = new Hono<{ Bindings: Bindings }>();
app.route("/", auth);
app.route("/", api);
app.get("/signed-out", (c) => c.html(signedOutPage()));
app.route("/", hub);
app.onError((error, c) => {
	console.log(JSON.stringify({ event: "hub_error", method: c.req.method, path: new URL(c.req.url).pathname.replace(/\/\d+/g, "/:id"), error: error.name }));
	return c.text("Something went wrong on this page. Try again; if it keeps happening, send Book Hub feedback.", 500);
});

// The connector's address is this worker's own URL + /mcp, worked out from the request — unless MCP_RESOURCE pins it.
const providers = new Map<string, OAuthProvider<Env>>();
function oauthFor(origin: string) {
	const resource = env.MCP_RESOURCE || `${origin}/mcp`;
	let provider = providers.get(resource);
	if (!provider) {
		provider = new OAuthProvider<Env>({
			apiRoute: "/mcp",
			apiHandler: { fetch: (request: Request, bindings: Env, ctx: ExecutionContext) => mcpHandler(request, bindings, ctx) },
			defaultHandler: app as any,
			authorizeEndpoint: "/authorize",
			tokenEndpoint: "/token",
			clientRegistrationEndpoint: "/register",
			resourceMetadata: { resource },
		});
		providers.set(resource, provider);
	}
	return provider;
}

// Local behaviour tests only: an unauthenticated connector at /mcp-dev that exists only when DEV_NO_AUTH=1
// (set in the gitignored .dev.vars) AND the request is to localhost — never on the deployed hub.
const devMcp = createMcpHandler(createServer, { route: "/mcp-dev", authContext: { props: { login: "local-test" } } });

const SIGN_IN_PATHS = new Set(["/register", "/authorize", "/token"]);

export default {
	async fetch(request: Request, bindings: Env, ctx: ExecutionContext) {
		const res = await route(request, bindings, ctx);
		// Security headers on every response (sign-in pages, /api, signed-out), not only hub pages.
		// Pages that set their own (the sign-in approval page) keep theirs.
		const missing = Object.entries(SECURITY_HEADERS).filter(([name]) => !res.headers.has(name));
		if (!missing.length || res.status === 101) return res;
		const out = new Response(res.body, res);
		for (const [name, value] of missing) out.headers.set(name, value);
		return out;
	},
} satisfies ExportedHandler<Env>;

async function route(request: Request, bindings: Env, ctx: ExecutionContext): Promise<Response> {
	{
		const url = new URL(request.url);
		if (SIGN_IN_PATHS.has(url.pathname) && request.method === "POST") {
			const limiter = (bindings as unknown as { AUTH_LIMIT?: RateLimit }).AUTH_LIMIT;
			const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
			if (limiter && !(await limiter.limit({ key: `${url.pathname}|${ip}` })).success) {
				console.log(JSON.stringify({ event: "rate_limited", path: url.pathname }));
				return new Response("Too many requests. Try again in a minute.", { status: 429, headers: { "Retry-After": "60" } });
			}
		}
		if (url.pathname === "/mcp-dev") {
			const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
			if (String(bindings.DEV_NO_AUTH) === "1" && local) return devMcp(request, bindings, ctx);
			return new Response("Not found", { status: 404 });
		}
		return oauthFor(url.origin).fetch(request, bindings, ctx);
	}
}
