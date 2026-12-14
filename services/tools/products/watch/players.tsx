import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type { QueueItem } from "./domain.js";

/** The room drives every player through this handle. Players have no controls of their own. */
export type PlayerHandle = {
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setVolume(volume: number): void;
  isPlaying(): boolean;
  time(): number | undefined;
  duration(): number | undefined;
};

type PlayerProps = { item: QueueItem; volume: number; onEnded(): void; ref: Ref<PlayerHandle> };

export function Player(props: PlayerProps) {
  return props.item.source.kind === "youtube"
    ? <YouTubePlayer {...props} videoId={props.item.source.videoId} />
    : <FilePlayer {...props} url={props.item.source.url} />;
}

function FilePlayer({ url, volume, onEnded, ref }: Omit<PlayerProps, "item"> & { url: string }) {
  const video = useRef<HTMLVideoElement>(null);
  useImperativeHandle(ref, () => ({
    play: () => { void video.current?.play().catch(() => {}); },
    pause: () => video.current?.pause(),
    seek: (seconds) => { if (video.current) video.current.currentTime = seconds; },
    setVolume: (value) => { if (video.current) video.current.volume = value; },
    isPlaying: () => Boolean(video.current && !video.current.paused && !video.current.ended),
    time: () => video.current?.currentTime,
    duration: () => (video.current && Number.isFinite(video.current.duration) ? video.current.duration : undefined),
  }), []);
  useEffect(() => { if (video.current) video.current.volume = volume; }, [volume]);
  return <video ref={video} src={url} className="size-full bg-black object-contain" playsInline preload="auto" onEnded={onEnded} />;
}

const YOUTUBE_ORIGIN = "https://www.youtube-nocookie.com";
type YouTubeInfo = { currentTime?: number; duration?: number; playerState?: number };

/** Controls the embed through the IFrame API message protocol, so the page loads no third-party script. */
function YouTubePlayer({ videoId, volume, onEnded, ref }: Omit<PlayerProps, "item"> & { videoId: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const state = useRef({ time: 0, timeAt: 0, duration: 0, playerState: -1, ready: false });
  const ended = useRef(onEnded);
  const volumeRef = useRef(volume);
  useEffect(() => { ended.current = onEnded; volumeRef.current = volume; });

  const command = (func: string, args: unknown[] = []) => {
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args, id: 1, channel: "widget" }), YOUTUBE_ORIGIN);
  };

  useEffect(() => {
    const listen = setInterval(() => {
      if (state.current.ready) { clearInterval(listen); return; }
      frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), YOUTUBE_ORIGIN);
    }, 250);
    const receive = (event: MessageEvent) => {
      if (event.origin !== YOUTUBE_ORIGIN || event.source !== frame.current?.contentWindow || typeof event.data !== "string") return;
      let message: { event?: string; info?: unknown };
      try { message = JSON.parse(event.data); } catch { return; }
      const current = state.current;
      if (!current.ready) {
        current.ready = true;
        command("addEventListener", ["onStateChange"]);
        command("unMute");
        command("setVolume", [Math.round(volumeRef.current * 100)]);
      }
      const previous = current.playerState;
      if (message.event === "onStateChange" && typeof message.info === "number") current.playerState = message.info;
      if (message.event === "infoDelivery" && message.info && typeof message.info === "object") {
        const info = message.info as YouTubeInfo;
        if (typeof info.currentTime === "number") { current.time = info.currentTime; current.timeAt = Date.now(); }
        if (typeof info.duration === "number" && info.duration > 0) current.duration = info.duration;
        if (typeof info.playerState === "number") current.playerState = info.playerState;
      }
      if (current.playerState === 0 && previous !== 0) ended.current();
    };
    window.addEventListener("message", receive);
    return () => { clearInterval(listen); window.removeEventListener("message", receive); };
  }, [videoId]);

  useEffect(() => { if (state.current.ready) command("setVolume", [Math.round(volume * 100)]); }, [volume]);

  useImperativeHandle(ref, () => ({
    play: () => command("playVideo"),
    pause: () => command("pauseVideo"),
    seek: (seconds) => {
      command("seekTo", [seconds, true]);
      state.current.time = seconds;
      state.current.timeAt = Date.now();
    },
    setVolume: (value) => command("setVolume", [Math.round(value * 100)]),
    // Buffering counts as playing, so the room does not send play again while the video loads.
    isPlaying: () => state.current.playerState === 1 || state.current.playerState === 3,
    time: () => {
      const current = state.current;
      if (!current.ready || !current.timeAt) return undefined;
      return current.time + (current.playerState === 1 ? (Date.now() - current.timeAt) / 1000 : 0);
    },
    duration: () => state.current.duration || undefined,
  }), []);

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const src = `${YOUTUBE_ORIGIN}/embed/${encodeURIComponent(videoId)}?enablejsapi=1&controls=0&disablekb=1&playsinline=1&rel=0&iv_load_policy=3&origin=${encodeURIComponent(origin)}`;
  return (
    <iframe
      ref={frame}
      key={videoId}
      src={src}
      title="YouTube video"
      className="size-full border-0 bg-black"
      allow="autoplay; encrypted-media; picture-in-picture"
      // YouTube refuses to play embeds that send no referrer. Only this site's origin is sent.
      referrerPolicy="strict-origin-when-cross-origin"
    />
  );
}
