import { afterEach, describe, expect, it, vi } from "vitest";
import { allowKitchenNetwork, bodyshopApi, kitchenApi, lookupBarcode, searchCatalog } from "./api";
import { pushChanges } from "./batch";
import { accessToken } from "../auth/session";

vi.mock("react-native", () => ({ Platform: { OS: "ios", Version: "26.1" } }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "1.2.0" } } }));
vi.mock("../auth/session", () => ({
  TOOLS_ORIGIN: "http://127.0.0.1:3000", currentSession: () => 1,
  accessToken: vi.fn(async () => "token"), SignedOut: class extends Error {}, Offline: class extends Error {},
}));

afterEach(() => { allowKitchenNetwork(false); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("reads that did not change", () => {
  const held = { today: "2026-11-07", planFrom: "2026-10-05", kitchens: [], tag: 'W/"one"' };
  const answer = (...responses: Response[]) => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => responses.shift()!);
    vi.stubGlobal("fetch", fetch);
    allowKitchenNetwork(true);
    return () => fetch.mock.calls.map(([, init]) => new Headers(init.headers).get("If-None-Match"));
  };

  it("answers the held content for a 304, and for a 200 that a native cache made from it", async () => {
    const sent = answer(new Response(null, { status: 304 }), Response.json(held, { headers: { ETag: held.tag } }), new Response(null, { status: 304 }));
    expect(await kitchenApi.pull(held)).toBe(held);
    expect(await kitchenApi.pull(held)).toBe(held);
    const diary = { day: "2026-11-07", tag: 'W/"two"' } as unknown as Awaited<ReturnType<typeof bodyshopApi.today>>;
    expect(await bodyshopApi.today(undefined, diary)).toBe(diary);
    expect(sent()).toEqual([held.tag, held.tag, 'W/"two"']);
  });

  it("keeps the tag through a token refresh", async () => {
    const sent = answer(new Response(null, { status: 401 }), new Response(null, { status: 304 }));
    expect(await kitchenApi.pull(held)).toBe(held);
    expect(sent()).toEqual([held.tag, held.tag]);
  });

  it("asks for everything without held content, and never accepts a 304 it did not ask for", async () => {
    const sent = answer(Response.json({ today: "2026-11-08" }, { headers: { ETag: 'W/"new"' } }), new Response(null, { status: 304 }));
    expect(await kitchenApi.pull(null)).toEqual({ today: "2026-11-08", tag: 'W/"new"' });
    await expect(kitchenApi.pull(null)).rejects.toThrow("304");
    expect(sent()).toEqual([null, null]);
  });

  it("drops the old tag when the server sends none", async () => {
    answer(Response.json({ today: "2026-11-08" }));
    expect((await kitchenApi.pull(held)).tag).toBeUndefined();
  });
});

describe("Kitchen API account boundary", () => {
  it("does not refresh a token or make requests in local mode: sync, catalogue search, barcode lookup, or Bodyshop", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    allowKitchenNetwork(false);
    vi.mocked(accessToken).mockClear();
    await expect(kitchenApi.pull()).rejects.toThrow();
    await expect(kitchenApi.push([])).rejects.toThrow();
    await expect(searchCatalog("Rice")).rejects.toThrow();
    await expect(lookupBarcode("4000000000000")).rejects.toThrow();
    await expect(bodyshopApi.day("2026-11-07")).rejects.toThrow();
    await expect(bodyshopApi.today()).rejects.toThrow();
    await expect(bodyshopApi.act({ type: "weight.log", day: "2026-11-07", kg: 70 })).rejects.toThrow();
    expect(accessToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not send an account request whose token finished after switching to local mode", async () => {
    let token!: (value: string) => void;
    vi.mocked(accessToken).mockImplementationOnce(() => new Promise((resolve) => { token = resolve; }));
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    allowKitchenNetwork(true);
    const request = searchCatalog("Rice");
    allowKitchenNetwork(false);
    token("old token");
    await expect(request).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not refresh for a late 401 after leaving account mode", async () => {
    let respond!: (response: Response) => void;
    vi.mocked(accessToken).mockClear();
    const fetch = vi.fn(() => new Promise<Response>((resolve) => { respond = resolve; }));
    vi.stubGlobal("fetch", fetch);
    allowKitchenNetwork(true);
    const request = kitchenApi.pull();
    await Promise.resolve();
    allowKitchenNetwork(false);
    respond(new Response(null, { status: 401 }));
    await expect(request).rejects.toThrow();
    expect(accessToken).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("splits a proxy 413 and delivers the original IDs in order", async () => {
    allowKitchenNetwork(true);
    const queue = ["雪", "Milk"].map((name, seq) => ({ seq, clientActionId: crypto.randomUUID(), kitchenId: "home",
      queuedAt: new Date().toISOString(), action: { type: "extra.add" as const, name } }));
    const requests: string[][] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const { actions } = JSON.parse(init.body) as { actions: typeof queue };
      requests.push(actions.map(item => item.action.name));
      if (actions.length > 1) return new Response("too large", { status: 413 });
      return Response.json({ results: [{ clientActionId: actions[0]!.clientActionId, status: "applied" }] });
    });
    const results = await pushChanges(queue, kitchenApi.push, () => true);
    expect(requests).toEqual([["雪", "Milk"], ["雪"], ["Milk"]]);
    expect(results.map(item => item.clientActionId)).toEqual(queue.map(item => item.clientActionId));
  });

  it("keeps authenticated account requests available after sign-in", async () => {
    const snapshot = { today: "2026-11-07", planFrom: "2026-10-05", kitchens: [] };
    const fetch = vi.fn(async () => Response.json(snapshot));
    vi.stubGlobal("fetch", fetch);
    allowKitchenNetwork(true);
    expect(await kitchenApi.pull()).toEqual(snapshot);
    expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:3000/api/kitchen/sync", expect.objectContaining({ headers: { Authorization: "Bearer token", Accept: "application/json" } }));
  });
});
