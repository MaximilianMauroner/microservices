import { createHmac } from "node:crypto";

/**
 * Where call connections may meet when two browsers cannot reach each other directly. Browsers
 * always try a direct path first (WebRTC ICE ranks direct pairs above relayed ones), so a relay
 * only carries a call when nothing else works: strict NATs, mobile networks, VPNs and firewalls
 * that only allow web traffic.
 */
export type IceServer = { urls: string[]; username?: string; credential?: string };
export type IceResponse = { iceServers: IceServer[]; relayUnavailable?: true };
export type IceLookup = () => Promise<IceServer[] | IceResponse>;

export type RelayConfig = {
  /** Cloudflare Realtime TURN: reachable over UDP, TCP and TLS on 443 from almost any network. */
  cloudflare?: { keyId: string; apiToken: string };
  /** A self-hosted coturn with `use-auth-secret`; credentials follow the TURN REST convention. */
  coturn?: { urls: string[]; secret: string };
};

type Environment = Readonly<Record<string, string | undefined>>;

export const PUBLIC_STUN: IceServer = { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] };
/** Relay logins last this long; active calls refresh them before they expire. */
const CREDENTIAL_TTL_SECONDS = 2 * 60 * 60;
/** Fresh logins are fetched at most this often and shared by everyone, so a full room asks once. */
const REUSE_MS = 30 * 60 * 1000;
const CLOUDFLARE_TIMEOUT_MS = 4000;
const TURN_URL = /^turns?:[^\s,]+$/;
const KEY_ID = /^[A-Za-z0-9_-]{8,128}$/;

export function loadRelayConfig(env: Environment): RelayConfig {
  const config: RelayConfig = {};
  const keyId = env.CLOUDFLARE_TURN_KEY_ID?.trim();
  const apiToken = env.CLOUDFLARE_TURN_API_TOKEN?.trim();
  if (keyId || apiToken) {
    if (!keyId || !apiToken) throw new Error("Set both CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_API_TOKEN, or neither");
    if (!KEY_ID.test(keyId)) throw new Error("CLOUDFLARE_TURN_KEY_ID is not a valid key id");
    if (/\s/.test(apiToken) || apiToken.length < 16) throw new Error("CLOUDFLARE_TURN_API_TOKEN is not a valid token");
    config.cloudflare = { keyId, apiToken };
  }
  const urls = env.WATCH_TURN_URLS?.split(",").map(url => url.trim()).filter(Boolean) ?? [];
  const secret = env.WATCH_TURN_SECRET?.trim();
  if (urls.length || secret) {
    if (!urls.length || !secret) throw new Error("Set both WATCH_TURN_URLS and WATCH_TURN_SECRET, or neither");
    if (!urls.every(url => TURN_URL.test(url))) throw new Error("WATCH_TURN_URLS must be turn: or turns: URLs, separated by commas");
    if (secret.length < 32 || /\s/.test(secret)) throw new Error("WATCH_TURN_SECRET must be at least 32 non-whitespace characters");
    config.coturn = { urls, secret };
  }
  return config;
}

/** The ICE servers handed to callers, noting when a configured relay could not be reached. */
export function createIceLookup(config: RelayConfig, fetcher: typeof fetch = fetch, now: () => number = Date.now): () => Promise<IceResponse> {
  let cached: { response: IceResponse; at: number } | null = null;
  let pending: Promise<IceResponse> | null = null;
  const relayConfigured = Boolean(config.cloudflare || config.coturn);

  const cloudflare = async (): Promise<IceServer[]> => {
    if (!config.cloudflare) return [];
    try {
      const response = await fetcher(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(config.cloudflare.keyId)}/credentials/generate-ice-servers`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.cloudflare.apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: CREDENTIAL_TTL_SECONDS }),
        redirect: "error",
        signal: AbortSignal.timeout(CLOUDFLARE_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return readCloudflare(await response.json());
    } catch (error) {
      console.warn(JSON.stringify({ event: "watch.relay.cloudflare_failed", error: error instanceof Error ? error.message : "unknown" }));
      return [];
    }
  };

  const coturn = (): IceServer[] => {
    if (!config.coturn) return [];
    const username = `${Math.floor(now() / 1000) + CREDENTIAL_TTL_SECONDS}:watch`;
    const credential = createHmac("sha1", config.coturn.secret).update(username).digest("base64");
    return [{ urls: config.coturn.urls, username, credential }];
  };

  const build = async (): Promise<IceResponse> => {
    const relays = [...await cloudflare(), ...coturn()];
    const iceServers = [PUBLIC_STUN, ...relays];
    const relayUnavailable = relayConfigured && relays.length === 0;
    const response: IceResponse = relayUnavailable ? { iceServers, relayUnavailable: true } : { iceServers };
    // Only remember a full answer; a failed relay is asked again on the next call.
    if (!relayUnavailable) cached = { response, at: now() };
    return response;
  };

  return async () => {
    if (cached && now() - cached.at < REUSE_MS) return cached.response;
    pending ??= build().finally(() => { pending = null; });
    return pending;
  };
}

/** The ICE servers handed to callers: public STUN, plus every configured relay that answers. */
export function createIceServers(config: RelayConfig, fetcher: typeof fetch = fetch, now: () => number = Date.now): () => Promise<IceServer[]> {
  const lookup = createIceLookup(config, fetcher, now);
  return async () => (await lookup()).iceServers;
}

/**
 * Reads Cloudflare's answer, which lists STUN and TURN URLs with one login. URLs on port 53 are
 * dropped: browsers refuse that port and would wait for it to time out.
 */
export function readCloudflare(body: unknown): IceServer[] {
  const raw = (body as { iceServers?: unknown })?.iceServers;
  const entries = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const servers: IceServer[] = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const { urls, username, credential } = entry as Record<string, unknown>;
    const list = (Array.isArray(urls) ? urls : [urls]).filter((url): url is string => typeof url === "string" && /^(stun|turns?):/.test(url) && !/:53(\?|$)/.test(url));
    if (!list.length) continue;
    const relay = list.some(url => url.startsWith("turn"));
    if (relay && (typeof username !== "string" || typeof credential !== "string")) continue;
    servers.push(relay ? { urls: list, username: username as string, credential: credential as string } : { urls: list });
  }
  return servers;
}
