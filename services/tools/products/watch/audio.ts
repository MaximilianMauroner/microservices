import { useCallback, useEffect, useRef, useState } from "react";

/**
 * One audio engine for the page. It measures who is talking in the call and, where the browser
 * ignores a video's volume (iPhone and iPad), it is how the movie gets quieter. Browsers only let
 * it make sound once a tap allowed it, so every tap that joins playback or the call unlocks it.
 */
let shared: AudioContext | null = null;

export function audioContext(): AudioContext | null {
  if (shared) return shared;
  if (typeof window === "undefined") return null;
  const AudioContextClass = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) return null;
  shared = new AudioContextClass();
  return shared;
}

/** Call from inside a tap or click. */
export function unlockAudio() {
  const context = audioContext();
  if (context && context.state !== "running") void context.resume().catch(() => {});
}

// iOS suspends the engine when the page goes to the background or a call comes in.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && shared && shared.state !== "running") void shared.resume().catch(() => {}); });
}

let settable: boolean | undefined;
/** iPhone and iPad keep every video at full volume whatever the page sets; only muting works. */
export function canSetMediaVolume(): boolean {
  if (settable !== undefined) return settable;
  if (typeof document === "undefined") return true;
  const probe = document.createElement("audio");
  probe.volume = 0.5;
  settable = probe.volume === 0.5;
  return settable;
}

export type DuckWhen = "off" | "others" | "anyone";
export type DuckSettings = { when: DuckWhen; level: number };
/** How loud the movie stays while someone talks, as a share of its normal volume. */
export const DUCK_LEVELS = [
  { level: 0.5, label: "A little" },
  { level: 0.3, label: "More" },
  { level: 0.15, label: "A lot" },
] as const;
const DUCK_KEY = "watch-together:duck";
const DEFAULT_DUCK: DuckSettings = { when: "others", level: 0.3 };

export function readDuck(raw: string | null): DuckSettings {
  try {
    const saved = JSON.parse(raw ?? "null") as Partial<DuckSettings> | null;
    const when = saved?.when === "off" || saved?.when === "others" || saved?.when === "anyone" ? saved.when : DEFAULT_DUCK.when;
    const level = DUCK_LEVELS.some(option => option.level === saved?.level) ? saved!.level! : DEFAULT_DUCK.level;
    return { when, level };
  } catch {
    return DEFAULT_DUCK;
  }
}

/** Whether the movie gets quieter while people in the call talk, kept per device. */
export function useDuck() {
  const [duck, setDuckState] = useState<DuckSettings>(() => {
    try { return readDuck(window.localStorage.getItem(DUCK_KEY)); } catch { return DEFAULT_DUCK; }
  });
  const setDuck = useCallback((next: DuckSettings) => {
    try { window.localStorage.setItem(DUCK_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
    setDuckState(next);
  }, []);
  return [duck, setDuck] as const;
}

/** How much of its normal volume the movie keeps right now: all of it, or less while the chosen people talk. */
export function duckFactor(duck: DuckSettings, othersTalking: boolean, selfTalking: boolean): number {
  const talking = duck.when === "anyone" ? othersTalking || selfTalking : duck.when === "others" ? othersTalking : false;
  return talking ? duck.level : 1;
}

/** Quieter within a quarter second, so the first word carries; louder again slowly, after a pause. */
const FADE_DOWN_MS = 250;
const FADE_UP_MS = 1200;
// Longer than the pauses between sentences, so a conversation keeps the movie down throughout.
const RELEASE_DELAY_MS = 1500;
const STEP_MS = 40;

/**
 * Follows `target` smoothly. Going down starts at once; going up waits a moment first, so the
 * movie does not pump up and down between someone's words.
 */
export function useSmooth(target: number): number {
  const [value, setValue] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    if (Math.abs(current.current - target) < 0.005) return;
    const down = target < current.current;
    const duration = down ? FADE_DOWN_MS : FADE_UP_MS;
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      const began = Date.now();
      const origin = current.current;
      timer = setInterval(() => {
        const progress = Math.min(1, (Date.now() - began) / duration);
        // Ease out: most of the change happens early, then it settles.
        const next = progress >= 1 ? target : origin + (target - origin) * (1 - (1 - progress) ** 2);
        current.current = next;
        setValue(next);
        if (progress >= 1) clearInterval(timer);
      }, STEP_MS);
    };
    const delay = down ? undefined : setTimeout(start, RELEASE_DELAY_MS);
    if (down) start();
    return () => { clearTimeout(delay); clearInterval(timer); };
  }, [target]);
  return value;
}
