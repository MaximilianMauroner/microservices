import { useLayoutEffect, useRef, type CSSProperties } from "react";

/** Where a video was moved to by this file. Its own event about that must not move the others back. */
const moved = new WeakMap<HTMLVideoElement, number>();
/** Two videos this close, in seconds, show the same moment. */
const SAME = .2;
/** A phone shows the first picture of a video only when it has to go to a moment. */
const FIRST = .001;

const move = (video: HTMLVideoElement, to: number) => { moved.set(video, to); video.currentTime = to; };

/** Before and after play, stop and jump together, so going from one to the other shows the same moment. A shorter one waits at its end. */
export function keepTogether(video: HTMLVideoElement, what: "play" | "pause" | "seeked") {
  if (what === "seeked") {
    const to = moved.get(video);
    moved.delete(video);
    if (to !== undefined && Math.abs(video.currentTime - to) < SAME) return;
  }
  for (const other of video.closest("[data-together]")?.querySelectorAll("video") ?? []) {
    if (other === video) continue;
    // A video also stops at its end, and the longer one goes on then.
    if (what === "pause") { if (!video.ended) other.pause(); continue; }
    const length = other.duration || 0, to = Math.min(video.currentTime, length);
    if (Math.abs(other.currentTime - to) > SAME) move(other, to);
    if (!video.paused && other.paused && to < length - SAME) void other.play().catch(() => undefined);
  }
}

/** A video with the browser's controls. Opened large, it goes on where the one on the page was. */
export function Video({ src, label, className, style, hidden = false, onSize }: { src: string; label: string; className?: string; style?: CSSProperties | undefined; hidden?: boolean; onSize?: (size: { width: number; height: number }) => void }) {
  const video = useRef<HTMLVideoElement>(null), from = useRef(0);
  useLayoutEffect(() => {
    const others = [...document.querySelectorAll("video")].filter((other) => other !== video.current && other.dataset.src === src);
    from.current = others.at(-1)?.currentTime ?? 0;
    for (const other of others) other.pause();
  }, [src]);
  return <video ref={video} data-src={src} src={src} aria-label={label} aria-hidden={hidden || undefined} tabIndex={hidden ? -1 : undefined} controls muted playsInline preload="metadata" className={className} style={style}
    onLoadedMetadata={({ currentTarget }) => {
      move(currentTarget, Math.min(from.current || FIRST, currentTarget.duration || FIRST));
      onSize?.({ width: currentTarget.videoWidth, height: currentTarget.videoHeight });
    }}
    onPlay={({ currentTarget }) => keepTogether(currentTarget, "play")} onPause={({ currentTarget }) => keepTogether(currentTarget, "pause")} onSeeked={({ currentTarget }) => keepTogether(currentTarget, "seeked")} />;
}
