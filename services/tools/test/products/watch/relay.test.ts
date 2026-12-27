import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createIceLookup, createIceServers, loadRelayConfig, readCloudflare } from "../../../products/watch/relay.js";

const CLOUDFLARE_ANSWER = {
  iceServers: [
    { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
    {
      urls: [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turn:turn.cloudflare.com:53?transport=udp",
        "turn:turn.cloudflare.com:3478?transport=tcp",
        "turns:turn.cloudflare.com:5349?transport=tcp",
        "turns:turn.cloudflare.com:443?transport=tcp",
      ],
      username: "user-1",
      credential: "pass-1",
    },
  ],
};

describe("relay config", () => {
  it("is empty without relay settings", () => {
    expect(loadRelayConfig({})).toEqual({});
  });

  it("reads Cloudflare and coturn settings", () => {
    expect(loadRelayConfig({
      CLOUDFLARE_TURN_KEY_ID: "key-id-123456",
      CLOUDFLARE_TURN_API_TOKEN: "token-abcdefghijklmnop",
      WATCH_TURN_URLS: "turn:turn.example.test:3478, turns:turn.example.test:5349",
      WATCH_TURN_SECRET: "s".repeat(32),
    })).toEqual({
      cloudflare: { keyId: "key-id-123456", apiToken: "token-abcdefghijklmnop" },
      coturn: { urls: ["turn:turn.example.test:3478", "turns:turn.example.test:5349"], secret: "s".repeat(32) },
    });
  });

  it("refuses half a configuration", () => {
    expect(() => loadRelayConfig({ CLOUDFLARE_TURN_KEY_ID: "key-id-123456" })).toThrow(/both/);
    expect(() => loadRelayConfig({ WATCH_TURN_SECRET: "s".repeat(32) })).toThrow(/both/);
    expect(() => loadRelayConfig({ WATCH_TURN_URLS: "https://x.test", WATCH_TURN_SECRET: "s".repeat(32) })).toThrow(/turn:/);
    expect(() => loadRelayConfig({ WATCH_TURN_URLS: "turn:x.test:3478", WATCH_TURN_SECRET: "short" })).toThrow(/32/);
  });
});

describe("ICE servers", () => {
  it("drops port 53, which browsers refuse", () => {
    const servers = readCloudflare(CLOUDFLARE_ANSWER);
    expect(servers).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478"] },
      {
        urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:3478?transport=tcp", "turns:turn.cloudflare.com:5349?transport=tcp", "turns:turn.cloudflare.com:443?transport=tcp"],
        username: "user-1",
        credential: "pass-1",
      },
    ]);
  });

  it("reads the older single-object answer and skips relays without a login", () => {
    expect(readCloudflare({ iceServers: { urls: "turn:t.test:3478", username: "u", credential: "c" } })).toEqual([{ urls: ["turn:t.test:3478"], username: "u", credential: "c" }]);
    expect(readCloudflare({ iceServers: [{ urls: ["turn:t.test:3478"] }] })).toEqual([]);
    expect(readCloudflare(null)).toEqual([]);
  });

  it("offers only public STUN without a relay", async () => {
    const servers = await createIceServers({})();
    expect(servers).toHaveLength(1);
    expect(servers[0]?.urls.every(url => url.startsWith("stun:"))).toBe(true);
  });

  it("asks Cloudflare once and shares the logins for a while", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(CLOUDFLARE_ANSWER), { status: 201 }));
    let time = 1_000_000;
    const lookup = createIceServers({ cloudflare: { keyId: "key-id-123456", apiToken: "token-abcdefghijklmnop" } }, fetcher as unknown as typeof fetch, () => time);
    const [first] = await Promise.all([lookup(), lookup()]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key-id-123456/credentials/generate-ice-servers");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token-abcdefghijklmnop");
    expect(JSON.parse(String(init.body))).toEqual({ ttl: 7200 });
    expect(first.some(server => server.username === "user-1")).toBe(true);
    time += 29 * 60 * 1000;
    await lookup();
    expect(fetcher).toHaveBeenCalledTimes(1);
    time += 2 * 60 * 1000;
    await lookup();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("falls back to STUN when Cloudflare fails, and asks again next time", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetcher = vi.fn(async () => new Response("nope", { status: 500 }));
    const lookup = createIceServers({ cloudflare: { keyId: "key-id-123456", apiToken: "token-abcdefghijklmnop" } }, fetcher as unknown as typeof fetch);
    const servers = await lookup();
    expect(servers.every(server => !server.username)).toBe(true);
    await lookup();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("signs coturn logins with the shared secret", async () => {
    const secret = "s".repeat(32);
    const lookup = createIceServers({ coturn: { urls: ["turn:turn.example.test:3478"], secret } }, fetch, () => 1_000_000_000);
    const relay = (await lookup()).find(server => server.username);
    expect(relay?.username).toBe(`${1_000_000 + 7200}:watch`);
    expect(relay?.credential).toBe(createHmac("sha1", secret).update(relay?.username ?? "").digest("base64"));
  });

  it("marks temporary relay failures separately from unconfigured relays", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unconfigured = await createIceLookup({})();
    expect(unconfigured.relayUnavailable).toBeUndefined();
    expect(unconfigured.iceServers.length).toBeGreaterThan(0);

    const failing = vi.fn(async () => new Response("nope", { status: 500 }));
    const failed = await createIceLookup({ cloudflare: { keyId: "key-id-123456", apiToken: "token-abcdefghijklmnop" } }, failing as unknown as typeof fetch)();
    expect(failed.relayUnavailable).toBe(true);
    expect(failed.iceServers.every(server => !server.username)).toBe(true);

    const healthy = vi.fn(async () => new Response(JSON.stringify(CLOUDFLARE_ANSWER), { status: 201 }));
    const ok = await createIceLookup({ cloudflare: { keyId: "key-id-123456", apiToken: "token-abcdefghijklmnop" } }, healthy as unknown as typeof fetch)();
    expect(ok.relayUnavailable).toBeUndefined();
    expect(ok.iceServers.some(server => server.username === "user-1")).toBe(true);
    warn.mockRestore();
  });
});
