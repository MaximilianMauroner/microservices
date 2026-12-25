import { createHash } from "node:crypto";
import type { PlatformPrincipal } from "#security";
import { principalSeesProduct } from "./access/product-access.js";

export type AppTokenResolver = (request: Request) => Promise<PlatformPrincipal | undefined>;

/**
 * Serves a native app request for one product. Only the app's bearer token opens it, never a cookie or an MCP token,
 * and the person needs access to the product as on the web.
 */
export async function asAppProduct(request: Request, resolveAppToken: AppTokenResolver, product: string, serve: (who: PlatformPrincipal) => Promise<Response>): Promise<Response> {
  const principal = await resolveAppToken(request);
  if (!principal) return Response.json({ error: "invalid_token" }, { status: 401, headers: { "Cache-Control": "no-store", "WWW-Authenticate": "Bearer" } });
  if (!principalSeesProduct(principal, product)) return Response.json({ error: "forbidden" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  return serve(principal);
}

/**
 * Answers a native app read, or an empty 304 when the app already holds exactly this content. Call it only inside `asAppProduct`.
 * The tag is weak because a proxy that compresses the answer may weaken a strong one. The queries still run; only the download is saved.
 */
export function taggedJson(request: Request, value: unknown): Response {
  const body = JSON.stringify(value);
  const tag = `W/"${createHash("sha256").update(body).digest("base64url")}"`;
  const headers = { "Cache-Control": "no-store", ETag: tag };
  const opaque = (one: string) => one.trim().replace(/^W\//, "");
  const held = request.headers.get("If-None-Match")?.split(",").map(opaque);
  if (held?.includes(opaque(tag))) return new Response(null, { status: 304, headers });
  return new Response(body, { headers: { ...headers, "Content-Type": "application/json" } });
}
