import { isRobot, SLUG_PATTERN } from "./domain.js";

type Resolve = (slug: string, count: boolean) => Promise<string | undefined>;

/** Answers `/s/:slug`. The redirect is temporary and uncached so an edited link takes effect at once. */
export async function handleShortLink(request: Request, slugParam: string, resolve: Resolve): Promise<Response> {
  const slug = decodeURIComponentSafe(slugParam).toLowerCase().replace(/\/$/, "");
  const target = SLUG_PATTERN.test(slug) ? await resolve(slug, request.method === "GET" && !isRobot(request.headers.get("user-agent"))) : undefined;
  const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" };
  if (!target) {
    return new Response(request.method === "HEAD" ? null : NOT_FOUND_PAGE, {
      status: 404,
      headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": NOT_FOUND_CSP }
    });
  }
  return new Response(null, { status: 302, headers: { ...headers, Location: target } });
}

function decodeURIComponentSafe(value: string) {
  try { return decodeURIComponent(value); } catch { return ""; }
}

/** The page has its own policy so the request middleware does not add one whose style nonce it lacks. */
const NOT_FOUND_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const NOT_FOUND_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>Link not found</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#fafafa;color:#18181b}main{max-width:28rem;padding:2rem;text-align:center}h1{font-size:1.25rem;margin:0 0 .5rem}p{margin:0;color:#52525b}@media (prefers-color-scheme:dark){body{background:#09090b;color:#fafafa}p{color:#a1a1aa}}</style></head><body><main><h1>This link does not exist</h1><p>It may have been mistyped, paused or removed.</p></main></body></html>`;
