import { brotliDecompressSync, constants, createBrotliDecompress, gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { compressHtml, preferredEncoding } from "../../app/compress-html.js";

const page = `<!doctype html>${"<li>Roasted tomato and basil, 20 minutes</li>".repeat(5_000)}`;

function requestFor(path: string, acceptEncoding: string | null = "gzip, deflate, br, zstd", method = "GET") {
  return new Request(`https://tools.example.test${path}`, {
    method,
    headers: acceptEncoding === null ? {} : { "Accept-Encoding": acceptEncoding }
  });
}

function html(body: BodyInit | null = page, init: ResponseInit = {}) {
  return new Response(body, { ...init, headers: { "Content-Type": "text/html; charset=utf-8", ...init.headers } });
}

describe("compressHtml", () => {
  it("sends a large product page in a fraction of its bytes", async () => {
    const response = compressHtml(requestFor("/kitchen/id/recipes"), html(page, {
      headers: { "Content-Length": String(page.length), ETag: '"page"', Vary: "Cookie", "Content-Security-Policy": "default-src 'none'" }
    }));
    const wire = Buffer.from(await response.arrayBuffer());

    expect(response.headers.get("Content-Encoding")).toBe("br");
    expect(response.headers.get("Vary")).toBe("Cookie, Accept-Encoding");
    expect(response.headers.has("Content-Length")).toBe(false);
    expect(response.headers.get("ETag")).toBe('W/"page"');
    expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    expect(brotliDecompressSync(wire).toString()).toBe(page);
    expect(wire.length).toBeLessThan(page.length / 5);
  });

  it("sends gzip to a client without Brotli", async () => {
    const response = compressHtml(requestFor("/money", "gzip"), html());
    expect(response.headers.get("Content-Encoding")).toBe("gzip");
    expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(page);
  });

  it("sends plain HTML that still varies when the client accepts no encoding", async () => {
    const response = compressHtml(requestFor("/bodyshop", null), html(page, { headers: { ETag: '"page"' } }));
    expect(response.headers.has("Content-Encoding")).toBe(false);
    expect(response.headers.get("Vary")).toBe("Accept-Encoding");
    expect(response.headers.get("ETag")).toBe('"page"');
    expect(await response.text()).toBe(page);
  });

  // These pages carry capability links, OAuth state or form tokens, or repeat text from the URL.
  it.each([
    "/", "/sign-in", "/app-review", "/consent", "/connect", "/settings", "/links", "/documents", "/reviews", "/reports", "/status",
    "/share/d/capability", "/markdown/d/capability", "/feedback/f/capability", "/feedback/share/capability",
    "/feedback/forms/id", "/watch/r/capability", "/artifacts/id", "/files/id", "/drop/capability", "/s/slug",
    "/publisher/receive", "/kitchenette", "/money?rule=guess", "/kitchen/id/recipes?guess"
  ])("leaves %s uncompressed", (path) => {
    const response = html();
    expect(compressHtml(requestFor(path), response)).toBe(response);
  });

  it.each([
    ["a redirect", html(null, { status: 302 })],
    ["no content", new Response(null, { status: 204 })],
    ["not modified", html(null, { status: 304 })],
    ["a partial response", html("part", { status: 206 })],
    ["an error page", html("missing", { status: 404 })],
    ["an encoded body", html("encoded", { headers: { "Content-Encoding": "gzip" } })],
    ["JSON", Response.json({ ok: true })]
  ])("leaves %s alone", (_name, response) => {
    expect(compressHtml(requestFor("/kitchen"), response)).toBe(response);
  });

  it("describes the compressed page for HEAD without compressing anything", () => {
    const response = compressHtml(requestFor("/kitchen", "br", "HEAD"), html(null, { headers: { "Content-Length": "9" } }));
    expect(response.headers.get("Content-Encoding")).toBe("br");
    expect(response.headers.has("Content-Length")).toBe(false);
    expect(response.body).toBeNull();
  });

  it("delivers the first streamed chunk before the page is finished", async () => {
    let upstream!: ReadableStreamDefaultController<Uint8Array>;
    const response = compressHtml(requestFor("/kitchen"), html(new ReadableStream<Uint8Array>({ start: (controller) => { upstream = controller; } })));
    const reader = response.body!.getReader();
    const decoder = createBrotliDecompress({ flush: constants.BROTLI_OPERATION_FLUSH });
    const decoded = new Promise<string>((resolve) => decoder.once("data", (chunk) => resolve(String(chunk))));

    upstream.enqueue(new TextEncoder().encode("<main>Loading</main>"));
    decoder.write((await reader.read()).value);
    expect(await decoded).toBe("<main>Loading</main>");

    await reader.cancel();
  });

  it("compresses chunks that are ready together in a few writes", async () => {
    const chunks = Array.from({ length: 200 }, (_, index) => new TextEncoder().encode(`<li>${index}</li>`.padEnd(2_000, "x")));
    const total = chunks.length;
    const response = compressHtml(requestFor("/kitchen"), html(new ReadableStream<Uint8Array>({
      pull: (controller) => {
        const chunk = chunks.shift();
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      }
    })));
    let writes = 0;
    for await (const _ of response.body!) writes += 1;
    expect(writes).toBeLessThan(total / 5);
  });

  it("releases the page render when the client disconnects", async () => {
    const cancelled = vi.fn();
    const response = compressHtml(requestFor("/kitchen"), html(new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(new TextEncoder().encode("<p>row</p>")),
      cancel: cancelled
    })));
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
  });

  it("fails the response when rendering fails midway", async () => {
    const response = compressHtml(requestFor("/kitchen"), html(new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode("<p>row</p>")),
      pull: (controller) => controller.error(new Error("render failed"))
    })));
    await expect(response.arrayBuffer()).rejects.toThrow();
  });
});

describe("preferredEncoding", () => {
  it.each([
    [null, undefined],
    ["", undefined],
    ["identity", undefined],
    ["deflate, zstd", undefined],
    ["gzip, br", "br"],
    ["GZIP", "gzip"],
    ["br;q=0.5, gzip;q=0.8", "gzip"],
    ["br;q=0, gzip", "gzip"],
    ["br;q=0, gzip;q=0.000", undefined],
    ["*", "br"],
    ["br;q=0, *", "gzip"],
    ["gzip, *;q=0", "gzip"],
    ["identity, br;q=0.5", undefined],
    ["identity;q=0.5, br ; q=1", "br"],
    ["br;q=broken", undefined]
  ])("reads %j as %s", (header, expected) => {
    expect(preferredEncoding(header)).toBe(expected);
  });
});
