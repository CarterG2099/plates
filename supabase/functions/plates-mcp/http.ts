// The connector over HTTP: who is asking, then the protocol.
//
// Claude finds out how to sign in from a 401 that names this function's
// metadata, which names Supabase Auth as the place that issues tokens. Those
// tokens are a member's own sign-in, so every query after this runs as them.
import { answerBody } from "./mcp.ts";
import type { Ctx } from "./tools.ts";

export interface Deps {
  /** This function's public address, e.g. https://<ref>.supabase.co/functions/v1/plates-mcp */
  resource: string;
  /** Where tokens come from: https://<ref>.supabase.co/auth/v1 */
  issuer: string;
  /**
   * The person a token belongs to and a database client acting as them, or
   * null for a token that isn't valid. `member` is false for someone signed
   * in who isn't in Plates.
   */
  connect: (token: string) => Promise<(Ctx & { member: boolean }) | null>;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, accept",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Expose-Headers": "www-authenticate, mcp-session-id",
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", ...headers } });

export function metadataUrl(resource: string) {
  return `${resource}/.well-known/oauth-protected-resource`;
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const path = new URL(req.url).pathname;
  if (path.endsWith("/.well-known/oauth-protected-resource")) {
    return json({
      resource: deps.resource,
      authorization_servers: [deps.issuer],
      bearer_methods_supported: ["header"],
      resource_name: "Plates",
    });
  }

  // No stream to open: every answer comes back on its own POST.
  if (req.method !== "POST") return json({ error: "POST a JSON-RPC message." }, 405, { Allow: "POST, OPTIONS" });

  const challenge = { "WWW-Authenticate": `Bearer resource_metadata="${metadataUrl(deps.resource)}"` };
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const ctx = token ? await deps.connect(token) : null;
  if (!ctx) return json({ error: "Sign in to Plates first." }, 401, challenge);
  if (!ctx.member) return json({ error: "This account isn't a Plates member." }, 403);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "That wasn't JSON." } }, 400);
  }

  const reply = await answerBody(body, { db: ctx.db, me: ctx.me, now: ctx.now, lookup: ctx.lookup });
  return reply == null ? new Response(null, { status: 202, headers: CORS }) : json(reply);
}
