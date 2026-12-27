import { createHash, randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NATIVE_APP_CODE_SECONDS, nativeApp } from "../../../platform/auth/native-app.js";
import { safeReturnPath } from "../../../platform/auth/return-path.js";

const origin = "https://tools.example.test";
const page = { origin, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-user": "?1" };

afterEach(() => vi.useRealTimers());

async function setup() {
  const accepted = { current: true };
  const database = { user: [], session: [], account: [], verification: [] } as Record<string, Record<string, unknown>[]>;
  const auth = betterAuth({
    baseURL: origin,
    basePath: "/api/auth",
    trustedOrigins: [origin],
    secret: "integration-test-secret-with-32-characters",
    database: memoryAdapter(database),
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: false },
    plugins: [nativeApp({ publicOrigin: origin, accepts: async () => accepted.current })]
  });
  const signUp = await auth.handler(new Request(`${origin}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ name: "Person", email: "person@example.test", password: "correct-horse-battery" })
  }));
  const cookie = cookies(signUp);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(32).toString("base64url");

  const authorize = (headers: Record<string, string> = { ...page, cookie }) => auth.handler(new Request(`${origin}/api/auth/native-app/authorize`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams({ challenge, state }).toString()
  }));
  const code = async () => {
    const response = await authorize();
    expect(response.status).toBe(303);
    const location = response.headers.get("location")!;
    expect(location).toMatch(/^intent:\/\/signin\?.*#Intent;scheme=net\.mauroner\.tools;package=net\.mauroner\.tools;end$/);
    const query = new URLSearchParams(location.slice(location.indexOf("?") + 1, location.indexOf("#")));
    expect(query.get("state")).toBe(state);
    return query.get("code")!;
  };
  const redeem = (body: { code: string; verifier: string }, headers: Record<string, string> = {}) =>
    auth.handler(new Request(`${origin}/api/auth/native-app/session`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body)
    }));
  return { auth, accepted, database, cookie, verifier, challenge, state, authorize, code, redeem };
}

describe("Android app sign-in", () => {
  it("opens one new session with the code and its verifier", async () => {
    const { auth, database, verifier, code, redeem } = await setup();
    const issued = await code();
    expect(JSON.stringify(database.verification)).not.toContain(issued);
    const response = await redeem({ code: issued, verifier });
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toMatch(/session_token=.*HttpOnly/i);
    const session = await auth.api.getSession({ headers: new Headers({ cookie: cookies(response) }) });
    expect(session?.user.email).toBe("person@example.test");
    expect(database.session).toHaveLength(2);
  });

  it("refuses a second use of a code", async () => {
    const { database, verifier, code, redeem } = await setup();
    const issued = await code();
    expect((await redeem({ code: issued, verifier })).status).toBe(200);
    const replay = await redeem({ code: issued, verifier });
    expect(replay.status).toBe(401);
    expect(replay.headers.get("set-cookie")).toBeNull();
    expect(database.session).toHaveLength(2);
  });

  it("gives only one session when the same code is redeemed twice at once", async () => {
    const { verifier, code, redeem } = await setup();
    const issued = await code();
    const both = await Promise.all([redeem({ code: issued, verifier }), redeem({ code: issued, verifier })]);
    expect(both.map((response) => response.status).sort()).toEqual([200, 401]);
  });

  it("refuses an expired code", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { verifier, code, redeem } = await setup();
    const issued = await code();
    vi.setSystemTime(Date.now() + (NATIVE_APP_CODE_SECONDS + 1) * 1000);
    expect((await redeem({ code: issued, verifier })).status).toBe(401);
  });

  it("refuses a wrong verifier and spends the code", async () => {
    const { database, verifier, code, redeem } = await setup();
    const issued = await code();
    expect((await redeem({ code: issued, verifier: "w".repeat(43) })).status).toBe(401);
    expect((await redeem({ code: issued, verifier })).status).toBe(401);
    expect(database.session).toHaveLength(1);
  });

  it("sends a signed-out caller to sign in and issues nothing", async () => {
    const { auth, database, challenge, state, authorize } = await setup();
    const query = new URLSearchParams({ challenge, state });
    const get = await auth.handler(new Request(`${origin}/api/auth/native-app/authorize?${query}`));
    expect(get.status).toBe(302);
    const signIn = new URL(get.headers.get("location")!, origin);
    expect(signIn.pathname).toBe("/sign-in");
    expect(safeReturnPath(signIn.searchParams.get("returnTo"))).toBe(`/api/auth/native-app/authorize?${query}`);
    expect((await authorize(page)).status).toBe(401);
    expect(database.verification).toHaveLength(0);
  });

  it("refuses a person the site no longer accepts, before and after the code", async () => {
    const { accepted, database, verifier, authorize, code, redeem } = await setup();
    const issued = await code();
    accepted.current = false;
    expect((await authorize()).status).toBe(401);
    expect((await redeem({ code: issued, verifier })).status).toBe(401);
    expect(database.session).toHaveLength(1);
  });

  it("shows a page that the person has to confirm", async () => {
    const { auth, cookie, challenge, state, database } = await setup();
    const response = await auth.handler(new Request(`${origin}/api/auth/native-app/authorize?${new URLSearchParams({ challenge, state })}`, { headers: { cookie } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await response.text()).toContain('<form method="post"');
    expect(database.verification).toHaveLength(0);
  });

  it.each([
    ["a script's fetch", { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }],
    ["a form that a script submitted", { "sec-fetch-user": "" }],
    ["a frame", { "sec-fetch-dest": "iframe" }],
    ["another site", { origin: "https://attacker.example.test" }]
  ])("issues no code to %s", async (_name, changed) => {
    const { database, cookie, authorize } = await setup();
    const response = await authorize({ ...page, cookie, ...changed });
    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
    expect(database.verification).toHaveLength(0);
  });

  it.each([{ origin }, { "sec-fetch-site": "same-origin" }] as Record<string, string>[])("does not redeem for a browser request %o", async (headers) => {
    const { verifier, code, redeem } = await setup();
    const response = await redeem({ code: await code(), verifier }, headers);
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});

function cookies(response: Response) {
  return response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
}
