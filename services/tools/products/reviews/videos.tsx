import { useLayoutEffect, useRef, type CSSProperties } from "react";

/** Two videos this close, in seconds, show the same moment. */
const SAME = .2;
/** Standing still, a difference shows sooner. */
const FRAME = .01;
/** A phone shows the first picture of a video only when it has to go to a moment. */
const FIRST = .001;
/** Where a video was moved to by this file. Its own event about that must not move the others. */
const moved = new WeakMap<HTMLVideoElement, number>();
/** Where each video was last, by address, so it goes on there when it is shown in another place. */
const places = new Map<string, number>();

/** Videos that are at their place. One that has loaded but not gone there yet says 0. */
const joined = new WeakSet<HTMLVideoElement>();

const move = (video: HTMLVideoElement, to: number) => { moved.set(video, to); video.currentTime = to; };
const isReady = (video: HTMLVideoElement) => video.readyState >= 1;
/** Before and after, or the versions of a comparison. Other videos go their own way. */
const pairOf = (video: HTMLVideoElement) => video.dataset.version === undefined ? [] : [...video.closest("[data-together]")?.querySelectorAll<HTMLVideoElement>("video[data-version]") ?? []];

/** Brings `other` to the moment of `video`, and starts it when that one plays. A shorter one waits at its end. */
function follow(video: HTMLVideoElement, other: HTMLVideoElement, near = SAME) {
  if (!isReady(other)) return;
  const to = Math.min(video.currentTime, other.duration);
  if (Math.abs(other.currentTime - to) > near) move(other, to);
  if (!video.paused && other.paused && to < other.duration - SAME) void other.play().catch(() => undefined);
}

/** Before and after play, stop and jump together, so going from one to the other shows the same moment. */
export function keepTogether(video: HTMLVideoElement, what: "play" | "pause" | "seeked" | "ratechange" | "timeupdate") {
  const others = pairOf(video).filter((other) => other !== video), to = moved.get(video);
  if (what === "timeupdate") {
    if (to !== undefined && !video.seeking && Math.abs(video.currentTime - to) > FRAME) moved.delete(video);
    // The first one on the screen leads. One that still loads catches up when it can play.
    if (video.paused || pairOf(video).find((one) => getComputedStyle(one).visibility !== "hidden") !== video) return;
    for (const other of others) if (!other.seeking && other.readyState >= 3) follow(video, other);
    return;
  }
  // Several moves in a row can end with several events, also while the last one still runs.
  if (what === "seeked" && (video.seeking || (to !== undefined && Math.abs(video.currentTime - to) <= FRAME))) return;
  // Max moved it himself, so a later jump back to the old place is his too.
  if (what === "seeked") moved.delete(video);
  for (const other of others) {
    // A video also stops at its end, and the longer one goes on then.
    if (what === "pause") { if (!video.ended) { other.pause(); follow(video, other, FRAME); } }
    else if (what === "ratechange") { if (other.playbackRate !== video.playbackRate) other.playbackRate = video.playbackRate; }
    else follow(video, other, video.paused ? FRAME : SAME);
  }
}

/** A video that has just loaded goes to where its pair is, or to where it was in another place on the page. */
export function join(video: HTMLVideoElement) {
  const ready = pairOf(video).filter((other) => other !== video && joined.has(other)), first = ready.find((other) => !other.paused) ?? ready[0];
  // A shorter one that waits at its end does not know how far this one was.
  const own = places.get(video.dataset.src!) ?? 0, further = first !== undefined && first.paused && first.currentTime >= first.duration - FRAME && own > first.currentTime;
  move(video, Math.min((first && !further ? first.currentTime : own) || FIRST, video.duration || FIRST));
  joined.add(video);
  if (!first || further) return;
  video.playbackRate = first.playbackRate;
  follow(first, video);
}

/** A video with the browser's controls. `version` makes it one of several that play together. */
export function Video({ src, label, version = false, className, style, hidden = false, onSize }: { src: string; label: string; version?: boolean; className?: string; style?: CSSProperties | undefined; hidden?: boolean; onSize?: (size: { width: number; height: number }) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useLayoutEffect(() => {
    const own = video.current!;
    for (const other of document.querySelectorAll("video")) if (other !== own && other.dataset.src === src && !other.paused) { places.set(src, other.currentTime); other.pause(); }
    return () => {
      if (!joined.has(own)) return;
      const at = own.currentTime;
      places.set(src, at);
      // The one on the page goes on where the large one was closed.
      for (const other of document.querySelectorAll("video")) if (other !== own && other.dataset.src === src && isReady(other)) move(other, at);
    };
  }, [src]);
  return <video ref={video} data-src={src} data-version={version ? "" : undefined} src={src} aria-label={label} aria-hidden={hidden || undefined} tabIndex={hidden ? -1 : undefined} controls muted playsInline preload="metadata" className={className} style={style}
    onLoadedMetadata={({ currentTarget }) => { join(currentTarget); onSize?.({ width: currentTarget.videoWidth, height: currentTarget.videoHeight }); }}
    onPlay={({ currentTarget }) => keepTogether(currentTarget, "play")} onPause={({ currentTarget }) => { places.set(src, currentTarget.currentTime); keepTogether(currentTarget, "pause"); }} onSeeked={({ currentTarget }) => { places.set(src, currentTarget.currentTime); keepTogether(currentTarget, "seeked"); }}
    onRateChange={({ currentTarget }) => keepTogether(currentTarget, "ratechange")} onTimeUpdate={({ currentTarget }) => keepTogether(currentTarget, "timeupdate")} />;
}
