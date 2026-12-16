import { afterEach, describe, expect, it, vi } from "vitest";
import { moneyGet, moneyJson } from "../../../products/money/money-requests.js";

function respond(body: string, status: number, type = "application/json") {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status, headers: { "Content-Type": type } })));
}

describe("Money requests", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("passes the server's own message through", async () => {
    respond(JSON.stringify({ message: "This statement was already imported." }), 409);
    await expect(moneyJson("/api/money/x", {})).rejects.toThrow("This statement was already imported.");
  });

  it("turns an HTML error page into a plain sentence instead of a parser error", async () => {
    respond("<html><body>Bad gateway</body></html>", 502, "text/html");
    await expect(moneyGet("/api/money/x")).rejects.toThrow("Money could not finish this. Try again in a moment.");
  });

  it("says so when a successful answer cannot be read", async () => {
    respond("not json", 200, "text/plain");
    await expect(moneyGet("/api/money/x")).rejects.toThrow("Money sent an unreadable answer. Reload the page and try again.");
  });

  it("returns the body of a successful answer", async () => {
    respond(JSON.stringify({ ok: true, affectedCount: 2 }), 200);
    await expect(moneyJson("/api/money/x", {})).resolves.toEqual({ ok: true, affectedCount: 2 });
  });
});
