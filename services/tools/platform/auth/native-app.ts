import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { BetterAuthPlugin, User } from "better-auth";
import { createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { NATIVE_APP_AUTHORIZE_PATH } from "./return-path.js";

/**
 * Hands the browser sign-in to the Tools Android app, which shows the site in a WebView. Google refuses to sign in
 * inside a WebView, so the person signs in in a Custom Tab and the app receives a one-time code.
 *
 * - The code opens a session only together with the verifier that the app generated (PKCE, RFC 7636).
 * - It works once, for one minute, and only for a person the site still accepts.
 * - The redirect names the app's package, so Android gives the code to no other app.
 * - Page scripts cannot use either step: issuing needs a navigation that the person started, whose redirect a script
 *   cannot read, and redeeming refuses every request that a browser sends.
 */
export const NATIVE_APP_PACKAGE = "net.mauroner.tools";
export const NATIVE_APP_CODE_SECONDS = 60;

const base64url43 = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const authorization = z.object({ challenge: base64url43, state: base64url43 });
const redemption = z.object({ code: base64url43, verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/) });
const storedCode = z.object({ userId: z.string(), challenge: z.string() });

const sha256 = (value: string) => createHash("sha256").update(value).digest("base64url");
const identifierFor = (code: string) => `native-app:${sha256(code)}`;

export function nativeApp({ publicOrigin, accepts }: { publicOrigin: string; accepts: (user: User) => Promise<boolean> }) {
  return {
    id: "native-app",
    rateLimit: [{ pathMatcher: (path: string) => path.startsWith("/native-app/"), window: 60, max: 20 }],
    endpoints: {
      nativeAppPage: createAuthEndpoint("/native-app/authorize", { method: "GET", query: authorization }, async (ctx) => {
        const session = await getSessionFromCtx(ctx);
        if (!session || !await accepts(session.user)) {
          const returnTo = `${NATIVE_APP_AUTHORIZE_PATH}?${new URLSearchParams(ctx.query)}`;
          return redirect(302, `/sign-in?${new URLSearchParams({ returnTo, reason: "session_required" })}`);
        }
        return confirmationPage(session.user.email, ctx.query);
      }),
      nativeAppAuthorize: createAuthEndpoint("/native-app/authorize", {
        method: "POST",
        body: authorization,
        metadata: { allowedMediaTypes: ["application/x-www-form-urlencoded"] }
      }, async (ctx) => {
        const headers = ctx.request?.headers;
        // Scripts cannot set these headers. A fetch is not a navigation, and only a press by the person sets `sec-fetch-user`.
        if (headers?.get("origin") !== publicOrigin || headers.get("sec-fetch-mode") !== "navigate" ||
          headers.get("sec-fetch-dest") !== "document" || headers.get("sec-fetch-user") !== "?1") return refused(403);
        const session = await getSessionFromCtx(ctx);
        if (!session || !await accepts(session.user)) return refused(401);
        const code = randomBytes(32).toString("base64url");
        await ctx.context.internalAdapter.createVerificationValue({
          identifier: identifierFor(code),
          value: JSON.stringify({ userId: session.user.id, challenge: ctx.body.challenge }),
          expiresAt: new Date(Date.now() + NATIVE_APP_CODE_SECONDS * 1000)
        });
        const query = new URLSearchParams({ code, state: ctx.body.state });
        return redirect(303, `intent://signin?${query}#Intent;scheme=${NATIVE_APP_PACKAGE};package=${NATIVE_APP_PACKAGE};end`);
      }),
      nativeAppSession: createAuthEndpoint("/native-app/session", { method: "POST", body: redemption }, async (ctx) => {
        // The app is not a browser. Refusing browser requests keeps a web page from signing this browser in to another account.
        const headers = ctx.request?.headers;
        if (!headers || headers.has("origin") || headers.has("sec-fetch-site")) return refused(403);
        // Consuming before any check gives each code one attempt, also with a wrong verifier.
        const row = await ctx.context.internalAdapter.consumeVerificationValue(identifierFor(ctx.body.code));
        if (!row || new Date(row.expiresAt).getTime() <= Date.now()) return refused(401);
        const { userId, challenge } = storedCode.parse(JSON.parse(row.value));
        const expected = Buffer.from(challenge);
        const actual = Buffer.from(sha256(ctx.body.verifier));
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return refused(401);
        const user = await ctx.context.internalAdapter.findUserById(userId);
        if (!user || !await accepts(user)) return refused(401);
        const session = await ctx.context.internalAdapter.createSession(user.id);
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
      })
    }
  } satisfies BetterAuthPlugin;
}

function redirect(status: 302 | 303, location: string) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store", Location: location } });
}

function refused(status: 401 | 403) {
  return new Response(JSON.stringify({ error: "sign_in_refused" }), {
    status,
    headers: { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" }
  });
}

/** `challenge` and `state` passed the base64url check, so only the email needs escaping. */
function confirmationPage(email: string, { challenge, state }: z.infer<typeof authorization>) {
  const safeEmail = email.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
  // The site sends `Referrer-Policy: no-referrer`, which would make this form send `Origin: null`.
  // The policy has no `form-action`: browsers apply it to redirects too, and it would block the return to the app.
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<meta name="robots" content="noindex, nofollow">
<title>Sign in to the Tools app</title>
<style>
:root { color-scheme: light dark }
body { font: 16px/1.5 system-ui, sans-serif; max-width: 22rem; margin: 0 auto; padding: 3rem 1.5rem; text-align: center }
button { font: inherit; width: 100%; padding: .75rem; border: 0; border-radius: .6rem; background: CanvasText; color: Canvas }
</style>
</head>
<body>
<h1>Sign in to the Tools app?</h1>
<p>The app on this phone gets access as <strong>${safeEmail}</strong>. Continue only if you just pressed “Sign in” in that app.</p>
<form method="post" action="${NATIVE_APP_AUTHORIZE_PATH}">
<input type="hidden" name="challenge" value="${challenge}">
<input type="hidden" name="state" value="${state}">
<button type="submit">Continue in the app</button>
</form>
</body>
</html>`, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
    }
  });
}
