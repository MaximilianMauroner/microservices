import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type { QueueItem } from "./domain.js";

/** The room drives every player through this handle. Players have no controls of their own. */
export type PlayerHandle = {
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setVolume(volume: number): void;
  /** Speeds up or slows down slightly to drift back into sync without a jump. */
  setRate(rate: number): void;
  /**
   * Whether small speed changes are cheap enough to close drift. A video element changes speed
   * seamlessly; YouTube may re-buffer, so it only follows the room's speed and seeks instead.
   */
  readonly smoothRate: boolean;
  isPlaying(): boolean;
  /**
   * Call inside a tap or click. iPhone and iPad load no video data and allow no sound until a
   * player starts from a user gesture, so this starts and immediately pauses it.
   */
  prime(): void;
  /** True while the player waits for data. The room does not correct drift then. */
  buffering(): boolean;
  /** Native fullscreen for browsers without element fullscreen, such as iPhone Safari. Returns false when unavailable. */
  nativeFullscreen(): boolean;
  time(): number | undefined;
  duration(): number | undefined;
};

/** `blocked`: the browser refused to start without a tap. `unsupported`: this device cannot show the video. */
/** `needs-tap`: an embed that only starts from a tap inside it, such as YouTube on iPhone and iPad. */
export type PlayerProblem = "blocked" | "unsupported" | "needs-tap";
type PlayerProps = { item: QueueItem; volume: number; onEnded(): void; onProblem(problem: PlayerProblem): void; ref: Ref<PlayerHandle> };

export function Player(props: PlayerProps) {
  return props.item.source.kind === "youtube"
    ? <YouTubePlayer {...props} videoId={props.item.source.videoId} />
    : <FilePlayer {...props} url={props.item.source.url} />;
}

function FilePlayer({ url, volume, onEnded, onProblem, ref }: Omit<PlayerProps, "item"> & { url: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const problem = useRef(onProblem);
  useEffect(() => { problem.current = onProblem; });
  // Sound with no picture means the device cannot decode the video, often AV1 on older iPads.
  useEffect(() => {
    const timer = setInterval(() => {
      const element = video.current;
      if (element && !element.paused && element.currentTime > 2 && element.videoWidth === 0) problem.current("unsupported");
    }, 1000);
    return () => clearInterval(timer);
  }, [url]);
  useImperativeHandle(ref, () => ({
    play: () => {
      void video.current?.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "NotAllowedError") problem.current("blocked");
      });
    },
    pause: () => video.current?.pause(),
    seek: (seconds) => { if (video.current) video.current.currentTime = seconds; },
    setVolume: (value) => { if (video.current) video.current.volume = value; },
    setRate: (rate) => { if (video.current && video.current.playbackRate !== rate) video.current.playbackRate = rate; },
    smoothRate: true,
    isPlaying: () => Boolean(video.current && !video.current.paused && !video.current.ended),
    prime: () => {
      const element = video.current;
      if (!element || !element.paused) return;
      if (element.readyState === HTMLMediaElement.HAVE_NOTHING) element.load();
      void element.play().then(() => element.pause()).catch(() => {});
    },
    buffering: () => Boolean(video.current && !video.current.paused && video.current.readyState < HTMLMediaElement.HAVE_FUTURE_DATA),
    nativeFullscreen: () => {
      const element = video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
      if (!element?.webkitEnterFullscreen) return false;
      element.webkitEnterFullscreen();
      return true;
    },
    time: () => video.current?.currentTime,
    duration: () => (video.current && Number.isFinite(video.current.duration) ? video.current.duration : undefined),
  }), []);
  useEffect(() => { if (video.current) video.current.volume = volume; }, [volume]);
  // preload="auto" lets the browser keep a generous buffer ahead of the play position.
  return <video ref={video} src={url} className="size-full bg-black object-contain" playsInline preload="auto" onEnded={onEnded}
    onError={() => { if (video.current?.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED || video.current?.error?.code === MediaError.MEDIA_ERR_DECODE) problem.current("unsupported"); }} />;
}

const YOUTUBE_ORIGIN = "https://www.youtube-nocookie.com";
type YouTubeInfo = { currentTime?: number; duration?: number; playerState?: number };

/** Controls the embed through the IFrame API message protocol, so the page loads no third-party script. */
/** YouTube player states: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued. */
const NOT_STARTED = new Set([-1, 5]);

function YouTubePlayer({ videoId, volume, onEnded, onProblem, ref }: Omit<PlayerProps, "item"> & { videoId: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const state = useRef({ time: 0, timeAt: 0, duration: 0, playerState: -1, ready: false, rate: 1, pendingSeek: 0, playRequestedAt: 0, reported: false });
  const ended = useRef(onEnded);
  const problem = useRef(onProblem);
  const volumeRef = useRef(volume);
  useEffect(() => { ended.current = onEnded; problem.current = onProblem; volumeRef.current = volume; });

  // iPhone and iPad refuse a scripted start. If the video stays unstarted, ask for a tap inside it.
  useEffect(() => {
    const timer = setInterval(() => {
      const current = state.current;
      if (current.reported || !current.ready || !current.playRequestedAt) return;
      if (NOT_STARTED.has(current.playerState) && Date.now() - current.playRequestedAt > 3000) {
        current.reported = true;
        problem.current("needs-tap");
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [videoId]);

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
    play: () => {
      const current = state.current;
      if (!current.playRequestedAt) current.playRequestedAt = Date.now();
      command("playVideo");
      if (current.pendingSeek > 0.5 && NOT_STARTED.has(current.playerState)) command("seekTo", [current.pendingSeek, true]);
      current.pendingSeek = 0;
    },
    pause: () => command("pauseVideo"),
    seek: (seconds) => {
      const current = state.current;
      current.time = seconds;
      current.timeAt = Date.now();
      // seekTo starts an unstarted or cued video, so the seek waits for the next play instead.
      if (NOT_STARTED.has(current.playerState)) { current.pendingSeek = seconds; return; }
      command("seekTo", [seconds, true]);
    },
    setVolume: (value) => command("setVolume", [Math.round(value * 100)]),
    setRate: (rate) => {
      if (state.current.rate === rate) return;
      state.current.rate = rate;
      command("setPlaybackRate", [rate]);
    },
    smoothRate: false,
    // Buffering counts as playing, so the room does not send play again while the video loads.
    isPlaying: () => state.current.playerState === 1 || state.current.playerState === 3,
    buffering: () => state.current.playerState === 3,
    prime: () => {},
    nativeFullscreen: () => false,
    time: () => {
      const current = state.current;
      if (!current.ready || !current.timeAt) return undefined;
      return current.time + (current.playerState === 1 ? (current.rate * (Date.now() - current.timeAt)) / 1000 : 0);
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
