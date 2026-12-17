import { useCallback, useEffect, useRef, useState } from "react";
import type { RoomAction, RoomState } from "./domain.js";

/** Set while the viewer is in the room's video call. */
export type CallState = { audio: boolean; video: boolean };
/** What this viewer is doing right now, shown to the others. */
export type ViewerStatus = { buffering?: boolean; typing?: boolean; away?: boolean };
export type Viewer = { id: string; name: string; call?: CallState; buffering?: true; typing?: true; away?: true };
export type ChatMessage = { id: number; at: number; name: string; text: string; reply?: { id: number; name: string; text: string } };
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

  const say = useCallback(async (text: string, replyTo?: number): Promise<boolean> => {
    const sentAt = Date.now();
    try {
      accept(await roomRequest(`/${encodeURIComponent(token)}/messages`, { method: "POST", body: JSON.stringify({ name, text, ...(replyTo ? { replyTo } : {}) }) }), sentAt);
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
export function usePresence(token: string, name: string, sessionId: string, call: CallState | null = null, status: ViewerStatus = {}) {
  const audio = call?.audio;
  const video = call?.video;
  const buffering = Boolean(status.buffering);
  const typing = Boolean(status.typing);
  useEffect(() => {
    const path = `/${encodeURIComponent(token)}`;
    const state = audio === undefined ? null : { audio, video: Boolean(video) };
    // A tab in the background counts as away, unless its viewer is in the call: they're still with everyone.
    const beat = () => {
      const away = document.visibilityState !== "visible" && !state;
      void request(`${path}/presence`, { method: "POST", body: JSON.stringify({ sessionId, name, call: state, status: { buffering, typing, away } }) }).catch(() => {});
    };
    const leave = () => {
      void fetch(`/api/watch/rooms${path}/leave`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }) }).catch(() => {});
    };
    // Going to the background and coming back are both reported at once, so the count stays true.
    const visible = () => beat();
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
  }, [token, name, sessionId, audio, video, buffering, typing]);
  // Leave only when the room itself changes or closes, not on every rename.
  useEffect(() => () => {
    void fetch(`/api/watch/rooms/${encodeURIComponent(token)}/leave`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }) }).catch(() => {});
  }, [token, sessionId]);
}

const ADJECTIVES = [
  "Sleepy", "Cosy", "Curious", "Sunny", "Quiet", "Brave", "Snacking", "Popcorn", "Fuzzy", "Jolly", "Cheeky", "Dreamy",
  "Mellow", "Zippy", "Plucky", "Breezy", "Giggly", "Toasty", "Wobbly", "Dapper", "Sparkly", "Chill", "Bouncy", "Witty",
];
const ANIMALS = [
  "Otter", "Fox", "Panda", "Owl", "Koala", "Badger", "Llama", "Penguin", "Hedgehog", "Sloth", "Capybara", "Lynx",
  "Walrus", "Moose", "Puffin", "Raccoon", "Gecko", "Narwhal", "Alpaca", "Hamster", "Quokka", "Seal", "Yak", "Lemur",
];
const NAME_CHOSEN_KEY = "watch-together:name-chosen";

function storage(): Storage | undefined {
  try { return window.localStorage; } catch { return undefined; }
}

/** A friendly made-up name, different from `not` when one is given. */
export function randomName(not?: string): string {
  const pick = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)]!;
  for (let tries = 0; tries < 8; tries++) {
    const name = `${pick(ADJECTIVES)} ${pick(ANIMALS)}`;
    if (name !== not) return name;
  }
  return `${pick(ADJECTIVES)} ${pick(ANIMALS)}`;
}

/**
 * This device's name in rooms. It starts as a made-up one; `chosen` says whether the viewer has
 * picked or confirmed a name yet, so the room can ask once.
 */
export function useViewerName() {
  const [name, setName] = useState(() => {
    const saved = storage()?.getItem(NAME_KEY);
    if (saved) return saved;
    const generated = randomName();
    storage()?.setItem(NAME_KEY, generated);
    return generated;
  });
  const [chosen, setChosen] = useState(() => storage()?.getItem(NAME_CHOSEN_KEY) === "yes");
  const save = useCallback((value: string) => {
    const clean = value.replace(/\s+/g, " ").trim().slice(0, 32);
    if (!clean) return;
    storage()?.setItem(NAME_KEY, clean);
    storage()?.setItem(NAME_CHOSEN_KEY, "yes");
    setName(clean);
    setChosen(true);
  }, []);
  return [name, save, chosen] as const;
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
