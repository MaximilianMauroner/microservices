import { useCallback, useEffect, useRef, useState } from "react";
import type { RoomAction, RoomState } from "./domain.js";

/** Set while the viewer is in the room's video call. */
export type CallState = { audio: boolean; video: boolean };
export type Viewer = { id: string; name: string; call?: CallState };
export type ChatMessage = { id: number; at: number; name: string; text: string };
export type RoomView = { token: string; version: number; expiresAt: number; state: RoomState; viewers: Viewer[]; messages: ChatMessage[]; serverNow: number };
export class RoomRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "RoomRequestError"; }
}

const HEARTBEAT_MS = 15_000;
/** Only quick answers measure the clock. A held long poll would skew it by many seconds. */
const CLOCK_SAMPLE_MAX_MS = 1500;
/** How much less a clock sample is trusted for every second it ages. */
const CLOCK_DRIFT_MS_PER_SECOND = 0.5;
const NAME_KEY = "watch-together:name";
const VOLUME_KEY = "watch-together:volume";

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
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
  const clockSampledAt = useRef(0);
  /** Actions go out one at a time, so a quick "2×" then "normal speed" arrive in that order. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const accept = useCallback((view: RoomView, sentAt: number) => {
    const receivedAt = Date.now();
    const roundTrip = receivedAt - sentAt;
    // Keep the most precise sample, but trust it less as it ages, so a later sample can replace it
    // after the clock drifts or the device sleeps.
    const agedError = clockError.current + (receivedAt - clockSampledAt.current) / 1000 * CLOCK_DRIFT_MS_PER_SECOND;
    if (roundTrip <= CLOCK_SAMPLE_MAX_MS && roundTrip <= agedError * 2) {
      clockOffset.current = view.serverNow - (sentAt + receivedAt) / 2;
      clockError.current = Math.max(roundTrip, 20);
      clockSampledAt.current = receivedAt;
    }
    if (view.version < version.current) return;
    version.current = view.version;
    setRoom(view);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const path = `/${encodeURIComponent(token)}`;
    /** The wait in flight. Waking up or a new network cancels it, since its connection may be dead. */
    let poll: AbortController | null = null;
    let wake: (() => void) | null = null;
    let lastHidden = 0;
    const refresh = () => {
      poll?.abort();
      wake?.();
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") lastHidden = Date.now();
      else if (Date.now() - lastHidden > 2000) refresh();
    };
    window.addEventListener("online", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", visibility);
    void (async () => {
      let failures = 0;
      while (!controller.signal.aborted) {
        const sentAt = Date.now();
        poll = new AbortController();
        try {
          // After a wake-up, ask for the room at once instead of waiting for the next change.
          const fresh = poll.signal;
          const query = version.current < 0 ? "" : `/updates?version=${version.current}`;
          accept(await roomRequest(`${path}${query}`, { signal: AbortSignal.any([controller.signal, fresh]) }), sentAt);
          setOffline(false);
          failures = 0;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (poll.signal.aborted) continue;
          if (error instanceof RoomRequestError && error.status === 404) { setGone(true); return; }
          setOffline(true);
          failures++;
          // Spread out retries, so a server restart is not met by every viewer at the same moment.
          const delay = Math.min(15_000, 1000 * 2 ** Math.min(failures, 4)) * (0.7 + Math.random() * 0.6);
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, delay);
            wake = () => { clearTimeout(timer); resolve(); };
          });
          wake = null;
        }
      }
    })();
    return () => {
      controller.abort();
      window.removeEventListener("online", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [token, accept]);

  const send = useCallback((action: RoomAction): Promise<boolean> => {
    const attempt = async () => {
      const sentAt = Date.now();
      try {
        accept(await roomRequest(`/${encodeURIComponent(token)}/actions`, { method: "POST", body: JSON.stringify({ ...action, by: name }) }), sentAt);
        setNotice(null);
        return true;
      } catch (error) {
        setNotice(error instanceof Error ? error.message : "That did not work. Try again.");
        return false;
      }
    };
    const result = queue.current.then(attempt, attempt);
    queue.current = result;
    return result;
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

/**
 * Tells the room this tab is watching, under `name`, until the tab closes. `call` says whether this
 * viewer is in the video call; a change is reported at once.
 */
export function usePresence(token: string, name: string, sessionId: string, call: CallState | null = null) {
  const audio = call?.audio;
  const video = call?.video;
  useEffect(() => {
    const path = `/${encodeURIComponent(token)}`;
    const state = audio === undefined ? null : { audio, video: Boolean(video) };
    const beat = () => { void request(`${path}/presence`, { method: "POST", body: JSON.stringify({ sessionId, name, call: state }) }).catch(() => {}); };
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
  }, [token, name, sessionId, audio, video]);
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
