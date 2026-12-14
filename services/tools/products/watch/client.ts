import { useCallback, useEffect, useRef, useState } from "react";
import type { RoomAction, RoomState } from "./domain.js";

export type Viewer = { id: string; name: string };
export type ChatMessage = { id: number; at: number; name: string; text: string };
export type RoomView = { token: string; version: number; expiresAt: number; state: RoomState; viewers: Viewer[]; messages: ChatMessage[]; serverNow: number };
export class RoomRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "RoomRequestError"; }
}

const HEARTBEAT_MS = 15_000;
/** Only quick answers measure the clock. A held long poll would skew it by many seconds. */
const CLOCK_SAMPLE_MAX_MS = 1500;
const NAME_KEY = "watch-together:name";
const VOLUME_KEY = "watch-together:volume";

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/watch/rooms${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init.headers },
    signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(40_000)]) : AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!response.ok) throw new RoomRequestError(response.status, body?.error?.message ?? "The room could not be reached.");
  return body as T;
}

export const roomRequest = (path: string, init: RequestInit = {}) => request<RoomView>(path, init);

/** Follows one room: loads it, waits for each change, and sends actions as `name`. */
export function useRoom(token: string, name: string) {
  const [room, setRoom] = useState<RoomView | null>(null);
  const [gone, setGone] = useState(false);
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const version = useRef(-1);
  /** Server clock minus this browser's clock, so every viewer computes the same position. */
  const clockOffset = useRef(0);
  const clockError = useRef(Infinity);

  const accept = useCallback((view: RoomView, sentAt: number) => {
    const receivedAt = Date.now();
    const roundTrip = receivedAt - sentAt;
    // Keep the most precise sample, but let a fresh good one replace it as clocks drift.
    if (roundTrip <= CLOCK_SAMPLE_MAX_MS && roundTrip <= clockError.current * 2) {
      clockOffset.current = view.serverNow - (sentAt + receivedAt) / 2;
      clockError.current = Math.max(roundTrip, 20);
    }
    if (view.version < version.current) return;
    version.current = view.version;
    setRoom(view);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const path = `/${encodeURIComponent(token)}`;
    void (async () => {
      while (!controller.signal.aborted) {
        const sentAt = Date.now();
        try {
          const query = version.current < 0 ? "" : `/updates?version=${version.current}`;
          accept(await roomRequest(`${path}${query}`, { signal: controller.signal }), sentAt);
          setOffline(false);
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof RoomRequestError && error.status === 404) { setGone(true); return; }
          setOffline(true);
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      }
    })();
    return () => controller.abort();
  }, [token, accept]);

  const send = useCallback(async (action: RoomAction): Promise<boolean> => {
    const sentAt = Date.now();
    try {
      accept(await roomRequest(`/${encodeURIComponent(token)}/actions`, { method: "POST", body: JSON.stringify({ ...action, by: name }) }), sentAt);
      setNotice(null);
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "That did not work. Try again.");
      return false;
    }
  }, [token, accept, name]);

  const say = useCallback(async (text: string): Promise<boolean> => {
    const sentAt = Date.now();
    try {
      accept(await roomRequest(`/${encodeURIComponent(token)}/messages`, { method: "POST", body: JSON.stringify({ name, text }) }), sentAt);
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The message was not sent.");
      return false;
    }
  }, [token, accept, name]);

  return { room, gone, offline, notice, send, say, clockOffset };
}

/** Tells the room this tab is watching, under `name`, until the tab closes. */
export function usePresence(token: string, name: string) {
  const [sessionId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    const path = `/${encodeURIComponent(token)}`;
    const beat = () => { void request(`${path}/presence`, { method: "POST", body: JSON.stringify({ sessionId, name }) }).catch(() => {}); };
    const leave = () => {
      void fetch(`/api/watch/rooms${path}/leave`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }) }).catch(() => {});
    };
    const visible = () => { if (document.visibilityState === "visible") beat(); };
    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", beat);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", beat);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [token, name, sessionId]);
  // Leave only when the room itself changes or closes, not on every rename.
  useEffect(() => () => {
    void fetch(`/api/watch/rooms/${encodeURIComponent(token)}/leave`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }) }).catch(() => {});
  }, [token, sessionId]);
}

const ADJECTIVES = ["Sleepy", "Cosy", "Curious", "Sunny", "Quiet", "Brave", "Snacking", "Popcorn"];
const ANIMALS = ["Otter", "Fox", "Panda", "Owl", "Koala", "Badger", "Llama", "Penguin"];

function storage(): Storage | undefined {
  try { return window.localStorage; } catch { return undefined; }
}

/** A display name kept in this browser, so returning viewers keep it. */
export function useViewerName() {
  const [name, setName] = useState(() => {
    const saved = storage()?.getItem(NAME_KEY);
    if (saved) return saved;
    const pick = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)]!;
    const generated = `${pick(ADJECTIVES)} ${pick(ANIMALS)}`;
    storage()?.setItem(NAME_KEY, generated);
    return generated;
  });
  const save = useCallback((value: string) => {
    const clean = value.replace(/\s+/g, " ").trim().slice(0, 32);
    if (!clean) return;
    storage()?.setItem(NAME_KEY, clean);
    setName(clean);
  }, []);
  return [name, save] as const;
}

/** Volume and mute stay per device, and survive reloads. */
export function useLocalVolume() {
  const [volume, setVolumeState] = useState(() => {
    const saved = Number(storage()?.getItem(VOLUME_KEY));
    return Number.isFinite(saved) && saved >= 0 && saved <= 1 && storage()?.getItem(VOLUME_KEY) !== null ? saved : 1;
  });
  const setVolume = useCallback((value: number) => {
    const clamped = Math.min(1, Math.max(0, value));
    storage()?.setItem(VOLUME_KEY, String(clamped));
    setVolumeState(clamped);
  }, []);
  return [volume, setVolume] as const;
}
