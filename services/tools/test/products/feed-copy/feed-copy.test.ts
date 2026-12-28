import { expect, it } from "vitest";
import type { FeedCopyBucket } from "../../../products/feed-copy/bucket.js";
import { handleFeedCopy } from "../../../products/feed-copy/http.js";

const tokens = { write: "w".repeat(32), read: "r".repeat(32) };
const picture = "/m/m/181-lab-b3b7ca820a-1.png", video = "/m/s/174-askmax-1.mp4";
const saved = "2026-12-28T19:45:00.000Z";

function memory() {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const bucket: FeedCopyBucket = {
    get: async (key) => { const body = files.get(key); return body && { body, bytes: body.length }; },
    put: async (key, body) => { files.set(key, new Uint8Array(body)); },
    list: async (prefix) => [...files.keys()].filter((key) => key.startsWith(prefix)),
    remove: async (keys) => { for (const key of keys) files.delete(key); },
    close: () => {}
  };
  const call = (method: string, path: string, body?: unknown, token = method === "GET" ? tokens.read : tokens.write, readOnly = false) =>
    handleFeedCopy(new Request(`https://tools.example/api/feed-copy${path}`, {
      method, headers: { authorization: `Bearer ${token}` },
      ...(body !== undefined && { body: body instanceof Uint8Array ? new Uint8Array(body) : JSON.stringify(body) })
    }), { bucket, tokens, readOnly });
  return { bucket, files, call };
}

it("gives back the last state and its media, and deletes media the next state does not name", async () => {
  const { files, call } = memory();
  expect((await call("GET", "/api/feed")).status).toBe(404);
  expect(await (await call("POST", "/missing", { media: [picture, video] })).json()).toEqual({ missing: [picture, video] });
  for (const path of [picture, video]) expect((await call("PUT", path, new Uint8Array([1, 2, 3]))).status).toBe(200);
  expect(await (await call("POST", "/missing", { media: [picture, video] })).json()).toEqual({ missing: [] });
  expect((await call("PUT", "/state", { saved, answers: { feed: { items: [1] } }, media: [picture, video] })).status).toBe(200);

  const feed = await call("GET", "/api/feed");
  expect(feed.headers.get("x-feed-saved")).toBe(saved);
  expect(feed.headers.get("cache-control")).toBe("private, no-store");
  expect(await feed.json()).toEqual({ items: [1] });
  const image = await call("GET", picture);
  expect([image.headers.get("content-type"), image.headers.get("content-length")]).toEqual(["image/png", "3"]);
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  expect((await call("GET", "/api/brief")).status).toBe(404);

  expect(await (await call("PUT", "/state", { saved, answers: { feed: {} }, media: [video] })).json()).toEqual({ ok: true, removed: 1 });
  expect([...files.keys()].sort()).toEqual(["arnulf-feed" + video, "arnulf-feed/state.json"]);
});

it("keeps reading and writing apart, and stays shut without tokens", async () => {
  const { bucket, call } = memory();
  expect((await call("GET", "/api/feed", undefined, tokens.write)).status).toBe(401);
  expect((await call("PUT", picture, new Uint8Array([1]), tokens.read)).status).toBe(401);
  expect((await call("PUT", picture, new Uint8Array([1]), tokens.write, true)).status).toBe(405);
  const request = new Request("https://tools.example/api/feed-copy/api/feed", { headers: { authorization: "Bearer undefined" } });
  expect((await handleFeedCopy(request, { bucket, tokens: undefined, readOnly: false })).status).toBe(503);
});

it("refuses private answers, other paths and a state without the feed", async () => {
  const { files, call } = memory();
  for (const body of [
    { saved, answers: { feed: {}, reactions: {} }, media: [] },
    { saved, answers: { brief: {} }, media: [] },
    { saved: "today", answers: { feed: {} }, media: [] },
    { saved, answers: { feed: {} }, media: ["/m/m/../../snapshots/private.png"] },
    []
  ]) expect((await call("PUT", "/state", body)).status).toBe(400);
  for (const path of ["/m/x/a.png", "/m/m/a.html", "/snapshots/private.json"]) expect((await call("PUT", path, new Uint8Array([1]))).status).toBe(404);
  for (const path of ["/api/reactions", "/state", "/api/constructor"]) expect((await call("GET", path)).status).toBe(404);
  expect(files.size).toBe(0);
});
