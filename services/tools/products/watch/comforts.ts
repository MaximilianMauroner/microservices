import { useEffect, useRef, useState } from "react";
import { parseVideoLink, splitLinks } from "./domain.js";
import { playlistIdOf } from "./youtube.js";

const LAST_ROOM_KEY = "watch-together:last-room";
const SEEN_KEY = "watch-together:seen:";

function storage(): Storage | undefined {
  try { return window.localStorage; } catch { return undefined; }
}

/** The pieces of `text` that are video or playlist links this room can play. */
export function videoLinksIn(text: string): string[] {
  return splitLinks(text).filter(part => {
    if (playlistIdOf(part)) return true;
    try { parseVideoLink(part); return true; } catch { return false; }
  });
}

/** Remembers this room, so the home screen app and links shared to it come back here. */
export function useLastRoom(token: string) {
  useEffect(() => { storage()?.setItem(LAST_ROOM_KEY, token); }, [token]);
}
export function lastRoom(): string | null {
  const token = storage()?.getItem(LAST_ROOM_KEY);
  return token && /^[0-9a-f]{48}$/.test(token) ? token : null;
}

/**
 * Links handed to the page in its address: `?add=` (any number of them), or `url` and `text` from
 * a phone's share sheet. Share sheets often put the link inside text such as "Look at this https://…".
 */
export function linksInAddress(search: string): string[] {
  const params = new URLSearchParams(search);
  const found = [...params.getAll("add"), params.get("url") ?? "", params.get("text") ?? ""].flatMap(videoLinksIn);
  return [...new Set(found)];
}

/** Keeps the screen on while `active`, as a video app does. Browsers drop the lock when the tab hides. */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    const wakeLock = (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock;
    if (!active || !wakeLock) return;
    let lock: { release(): Promise<void> } | null = null;
    let stopped = false;
    const acquire = () => {
      if (document.visibilityState !== "visible" || lock) return;
      void wakeLock.request("screen").then(held => {
        if (stopped) void held.release().catch(() => {});
        else {
          lock = held;
          (held as unknown as EventTarget).addEventListener?.("release", () => { lock = null; });
        }
      }).catch(() => {});
    };
    acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", acquire);
      void lock?.release().catch(() => {});
      lock = null;
    };
  }, [active]);
}

/** A short buzz on phones that can (Android). iPhones have no vibration for web pages. */
export function buzz(pattern: number | number[]) {
  if (document.visibilityState !== "visible") return;
  try { navigator.vibrate?.(pattern); } catch { /* unsupported */ }
}

/**
 * Links pasted or dropped anywhere on the page outside a text field go straight into the queue.
 * Returns whether something is being dragged over the page, for a drop hint.
 */
export function usePasteAndDrop(onLinks: (links: string[]) => void) {
  const latest = useRef(onLinks);
  useEffect(() => { latest.current = onLinks; });
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const typing = (target: EventTarget | null) => (target as Element | null)?.closest?.("input, textarea, [contenteditable='true']");
    const paste = (event: ClipboardEvent) => {
      if (typing(event.target)) return;
      const links = videoLinksIn(event.clipboardData?.getData("text") ?? "");
      if (!links.length) return;
      event.preventDefault();
      latest.current(links);
    };
    let depth = 0;
    const carriesLink = (event: DragEvent) => Boolean(event.dataTransfer?.types.some(type => type === "text/uri-list" || type === "text/plain"));
    const enter = (event: DragEvent) => { if (carriesLink(event)) { depth++; setDragging(true); } };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
    const over = (event: DragEvent) => { if (carriesLink(event) && !typing(event.target)) event.preventDefault(); };
    const drop = (event: DragEvent) => {
      depth = 0;
      setDragging(false);
      if (typing(event.target)) return;
      const links = videoLinksIn(`${event.dataTransfer?.getData("text/uri-list") ?? ""}\n${event.dataTransfer?.getData("text/plain") ?? ""}`);
      if (!links.length) return;
      event.preventDefault();
      latest.current([...new Set(links)]);
    };
    window.addEventListener("paste", paste);
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("paste", paste);
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return dragging;
}

/**
 * On a phone, turning it sideways while a video plays fills the screen with it, and turning it
 * back returns to the page, like a video app. Only a fill this hook started is undone by it.
 */
export function useRotateToFill(enabled: boolean, filled: boolean, setFill: (value: boolean) => void) {
  const ours = useRef(false);
  const latest = useRef({ filled, setFill });
  useEffect(() => { latest.current = { filled, setFill }; });
  useEffect(() => {
    if (!enabled) return;
    const phone = window.matchMedia("(pointer: coarse) and (max-height: 600px), (pointer: coarse) and (max-width: 600px)");
    const landscape = window.matchMedia("(orientation: landscape)");
    const change = () => {
      if (!phone.matches) return;
      const { filled: isFilled, setFill: fill } = latest.current;
      if (landscape.matches && !isFilled) { ours.current = true; fill(true); }
      else if (!landscape.matches && isFilled && ours.current) { ours.current = false; fill(false); }
    };
    landscape.addEventListener("change", change);
    return () => landscape.removeEventListener("change", change);
  }, [enabled]);
  useEffect(() => { if (!filled) ours.current = false; }, [filled]);
}

/** The newest chat message this device saw in this room on an earlier visit. */
export function useSeenMessages(token: string, newestId: number | undefined) {
  const [before] = useState(() => Number(storage()?.getItem(SEEN_KEY + token) ?? 0) || 0);
  useEffect(() => {
    if (newestId === undefined) return;
    const save = () => { if (document.visibilityState === "visible") storage()?.setItem(SEEN_KEY + token, String(newestId)); };
    save();
    document.addEventListener("visibilitychange", save);
    return () => document.removeEventListener("visibilitychange", save);
  }, [token, newestId]);
  return before;
}

type FileFacts = { thumbnail?: string; duration?: number };
const fileFacts = new Map<string, Promise<FileFacts>>();
let running = 0;
const waiting: (() => void)[] = [];

/**
 * A still frame and the length of a video file, read by the browser itself, for the queue. A file
 * whose server does not allow it (no CORS) still gets its length, without a picture.
 */
export function useFileFacts(url: string | null): FileFacts {
  const [facts, setFacts] = useState<FileFacts>({});
  useEffect(() => {
    if (!url) return;
    let alive = true;
    let found = fileFacts.get(url);
    if (!found) {
      found = queued(() => readFile(url));
      fileFacts.set(url, found);
    }
    void found.then(value => { if (alive) setFacts(value); });
    return () => { alive = false; };
  }, [url]);
  return facts;
}

async function queued<T>(work: () => Promise<T>): Promise<T> {
  // Two at a time, so a long queue does not start dozens of downloads at once.
  if (running >= 2) await new Promise<void>(resolve => waiting.push(resolve));
  running++;
  try { return await work(); } finally { running--; waiting.shift()?.(); }
}

function readFile(url: string, picture = true): Promise<FileFacts> {
  return new Promise(resolve => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    if (picture) video.crossOrigin = "anonymous";
    let done = false;
    const finish = (facts: FileFacts) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      resolve(facts);
    };
    const timer = setTimeout(() => finish(Number.isFinite(video.duration) ? { duration: video.duration } : {}), 15_000);
    video.addEventListener("loadedmetadata", () => {
      const duration = Number.isFinite(video.duration) ? video.duration : undefined;
      if (!picture || !duration) { finish(duration ? { duration } : {}); return; }
      video.currentTime = Math.min(duration * 0.1, 60);
    });
    video.addEventListener("seeked", () => {
      const duration = Number.isFinite(video.duration) ? video.duration : undefined;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 160;
        canvas.height = Math.round(160 * ((video.videoHeight || 9) / (video.videoWidth || 16)));
        canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish({ thumbnail: canvas.toDataURL("image/jpeg", 0.7), ...(duration ? { duration } : {}) });
      } catch {
        finish(duration ? { duration } : {});
      }
    });
    video.addEventListener("error", () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Without CORS the picture can't be read, but the length still can.
      resolve(picture ? readFile(url, false) : {});
    });
    video.src = url;
  });
}
