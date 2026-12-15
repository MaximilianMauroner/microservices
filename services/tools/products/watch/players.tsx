import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { QueueItem } from "./domain.js";
import { audioContext, canSetMediaVolume } from "./audio.js";
import { deviceProfile, JellyfinError, reportPlayback, resolveStream, useConversionRate, useJellyfinSession, type JellyfinStream, type Subtitle } from "./jellyfin.js";

/** How often a Jellyfin viewer tells the server where they are. */
const JELLYFIN_PROGRESS_MS = 10_000;

/** Links to files uploaded to this site. Their storage allows the cross-origin reads Web Audio needs. */
function isOwnUpload(url: string): boolean {
  try { return new URL(url).pathname.startsWith("/files/"); } catch { return false; }
}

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
  /** Opens picture-in-picture, or returns false when this player or browser cannot. */
  pictureInPicture(): boolean;
  isPlaying(): boolean;
  /**
   * Call inside a tap or click. iPhone and iPad load no video data and allow no sound until a
   * player starts from a user gesture, so this starts and immediately pauses it.
   */
  /**
   * Unlocks playback from inside a tap, for browsers that only start media from one. With
   * `keepPlaying` the video keeps going (the room is playing), otherwise it stops again at once.
   */
  prime(keepPlaying: boolean): void;
  /** Retry a stalled native playlist without losing Safari's per-element playback permission. */
  reloadNativeHls?(): boolean;
  /** True while the player waits for data. The room does not correct drift then. */
  buffering(): boolean;
  time(): number | undefined;
  duration(): number | undefined;
  /** What the player is doing right now, for the playback details panel. */
  stats(): PlayerStats;
};

export type PlayerStats = {
  state: string;
  /** Seconds of video downloaded past the play position. */
  bufferedAhead?: number;
  /** Where the downloaded stretch around the play position ends, in seconds of video. */
  bufferedEnd?: number;
  resolution?: string;
  droppedFrames?: string;
  rate: number;
};

/** `blocked`: the browser refused to start without a tap. `unsupported`: this device cannot show the video. */
/** `needs-tap`: an embed that only starts from a tap inside it, such as YouTube on iPhone and iPad. */
/** `needs-jellyfin`: a Jellyfin video and this device is not signed in to its server. */
/** `jellyfin-error`: Jellyfin refused or failed to start the video; the detail says why. */
export type PlayerProblem = "blocked" | "unsupported" | "needs-tap" | "needs-jellyfin" | "jellyfin-error";
type PlayerProps = {
  item: QueueItem;
  volume: number;
  captions: boolean;
  onEnded(): void;
  /** `null` means an earlier problem went away, for example the picture appeared after all. */
  onProblem(problem: PlayerProblem | null, detail?: string): void;
  /** Notable player events in words, for the playback details panel. */
  onEvent(text: string): void;
  ref: Ref<PlayerHandle>;
};

const READY_STATES = ["no data", "info only", "current frame", "some ahead", "enough ahead"];
const fixed = (seconds: number) => seconds.toFixed(1);

export function Player(props: PlayerProps) {
  const source = props.item.source;
  return source.kind === "youtube" ? <YouTubePlayer {...props} videoId={source.videoId} />
    : source.kind === "jellyfin" ? <JellyfinPlayer {...props} server={source.server} itemId={source.itemId} />
    : <FilePlayer {...props} url={source.url} />;
}

/**
 * Plays a Jellyfin video with this viewer's own sign-in: Jellyfin says whether this browser can take
 * the file as it is or needs it converted, and the file player does the rest.
 */
function JellyfinPlayer({ server, itemId, ref, ...props }: Omit<PlayerProps, "item"> & { server: string; itemId: string }) {
  const session = useJellyfinSession();
  const rate = useConversionRate();
  const usable = session?.server === server ? session : null;
  const [stream, setStream] = useState<JellyfinStream | null>(null);
  // Set once this device failed to play the original, so Jellyfin converts it instead.
  const [convert, setConvert] = useState(() => convertOnThisDevice.has(`${server} ${itemId}`));
  const original = useRef<{ session: typeof session; itemId: string } | null>(null);
  const inner = useRef<PlayerHandle>(null);
  const problem = useRef(props.onProblem);
  const logEvent = useRef(props.onEvent);
  const waitingFor = useRef("not signed in to Jellyfin");
  useEffect(() => { problem.current = props.onProblem; logEvent.current = props.onEvent; });

  useEffect(() => {
    // A conversion preference change must not interrupt an original already playing.
    if (!convert && original.current?.session === usable && original.current.itemId === itemId) return;
    original.current = null;
    setStream(null);
    if (!usable) { waitingFor.current = "not signed in to Jellyfin"; problem.current("needs-jellyfin"); return; }
    waitingFor.current = "asking Jellyfin how to play this";
    const controller = new AbortController();
    const probe = document.createElement("video");
    logEvent.current("asking Jellyfin how to play this");
    resolveStream(usable, itemId, deviceProfile(type => probe.canPlayType(type) !== ""), controller.signal, rate, convert)
      .then(next => {
        logEvent.current(`Jellyfin ${next.method === "Transcode" ? "converts the video for this device" : "sends the original file"}${next.hls ? " over HLS" : ""}${next.subtitles.length ? `, ${next.subtitles.length} subtitle track${next.subtitles.length === 1 ? "" : "s"}` : ""}`);
        problem.current(null);
        if (next.method === "DirectStream") original.current = { session: usable, itemId };
        setStream(next);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        waitingFor.current = "Jellyfin couldn't start the video";
        problem.current("jellyfin-error", error instanceof JellyfinError ? error.message : "Jellyfin couldn't start this video.");
      });
    return () => controller.abort();
  }, [usable?.server, usable?.token, usable?.userId, itemId, rate, convert]);

  // The browser said it plays the original, then showed no picture or rejected the file. Jellyfin
  // can convert it to H.264, which every browser plays, so ask for that before showing a problem.
  const onProblem = (next: PlayerProblem | null, detail?: string) => {
    if (next === "unsupported" && stream?.method === "DirectStream" && !convert) {
      convertOnThisDevice.add(`${server} ${itemId}`);
      logEvent.current("this device can't play the original file; asking Jellyfin to convert it");
      setConvert(true);
      return;
    }
    props.onProblem(next, detail);
  };

  // Jellyfin keeps a conversion alive only while it hears from the viewer, and fills in its own
  // Continue Watching from the same reports.
  useEffect(() => {
    if (!stream || !usable) return;
    const position = () => inner.current?.time() ?? 0;
    const paused = () => !(inner.current?.isPlaying() ?? false);
    reportPlayback(usable, itemId, stream, "start", position(), paused());
    let last = position();
    const timer = setInterval(() => { last = position(); reportPlayback(usable, itemId, stream, "progress", last, paused()); }, JELLYFIN_PROGRESS_MS);
    return () => { clearInterval(timer); reportPlayback(usable, itemId, stream, "stop", inner.current?.time() ?? last, true); };
  }, [stream]);

  useImperativeHandle(ref, () => ({
    play: () => inner.current?.play(),
    pause: () => inner.current?.pause(),
    seek: seconds => inner.current?.seek(seconds),
    setVolume: value => inner.current?.setVolume(value),
    setRate: rate => inner.current?.setRate(rate),
    smoothRate: true,
    pictureInPicture: () => inner.current?.pictureInPicture() ?? false,
    isPlaying: () => inner.current?.isPlaying() ?? false,
    prime: keepPlaying => inner.current?.prime(keepPlaying),
    reloadNativeHls: () => inner.current?.reloadNativeHls?.() ?? false,
    buffering: () => inner.current?.buffering() ?? false,
    time: () => inner.current?.time(),
    duration: () => inner.current?.duration(),
    stats: () => inner.current?.stats() ?? { state: waitingFor.current, rate: 1 },
  }), []);

  if (!stream) return <div className="size-full bg-black" />;
  return <FilePlayer key={stream.url} {...props} onProblem={onProblem} ref={inner} url={stream.url} hls={stream.hls} subtitles={stream.subtitles} crossOrigin />;
}

/** Jellyfin items this page already saw fail as originals. Try again goes straight to a conversion. */
const convertOnThisDevice = new Set<string>();

/** Whether this browser plays HLS playlists by itself, as Safari does. Others need hls.js. */
function playsHlsNatively(): boolean {
  return typeof document !== "undefined" && document.createElement("video").canPlayType("application/vnd.apple.mpegurl") !== "";
}

/** The subtitle track to show: the file's default, else one in the browser's language, else the first. */
function preferredSubtitle(subtitles: readonly Subtitle[]): number {
  const marked = subtitles.findIndex(track => track.preferred);
  if (marked >= 0) return marked;
  const language = typeof navigator === "undefined" ? "" : navigator.language.slice(0, 2).toLowerCase();
  const local = subtitles.findIndex(track => track.language?.slice(0, 2).toLowerCase() === language);
  return local >= 0 ? local : 0;
}

/** The downloaded stretch that contains the play position. */
function bufferedAround(element: HTMLVideoElement): { ahead: number; end: number } | undefined {
  const time = element.currentTime;
  for (let index = 0; index < element.buffered.length; index++) {
    const start = element.buffered.start(index);
    const end = element.buffered.end(index);
    if (time >= start - 0.25 && time <= end + 0.25) return { ahead: Math.max(0, end - time), end };
  }
  return undefined;
}

type FileProps = Omit<PlayerProps, "item"> & {
  url: string;
  /** An HLS playlist rather than a file. */
  hls?: boolean;
  subtitles?: readonly Subtitle[];
  /** The server allows cross-origin reads, which subtitle tracks from another site need. */
  crossOrigin?: boolean;
};

function FilePlayer({ url, hls = false, subtitles = [], crossOrigin = false, volume, captions, onEnded, onProblem, onEvent, ref }: FileProps) {
  const video = useRef<HTMLVideoElement>(null);
  /** Set while hls.js feeds the video. It recovers from its own errors, so the file reload stays out. */
  const hlsPlayer = useRef<{ destroy(): void } | null>(null);
  const [native] = useState(() => !hls || playsHlsNatively());
  /** A jump asked for before the stream's length was known; applied as soon as it is. */
  const pendingSeek = useRef<number | null>(null);
  const problem = useRef(onProblem);
  const logEvent = useRef(onEvent);
  const unsupported = useRef(false);
  /**
   * iPhone and iPad ignore a video's volume, so this site's own uploads, which allow it, play
   * through the audio engine there, and a gain sets their volume. Other servers may not allow it,
   * and asking would stop their videos from loading at all, so they keep full volume on those devices.
   */
  const [routable] = useState(() => !canSetMediaVolume() && isOwnUpload(url));
  const gain = useRef<GainNode | null>(null);
  const applyVolume = (value: number) => {
    const element = video.current;
    if (!element) return;
    if (!routable) { element.volume = value; return; }
    if (!gain.current && value < 1) {
      const context = audioContext();
      // Routing is for good: a stopped engine would leave the video silent, so only a running one routes.
      if (!context || context.state !== "running") return;
      try {
        const node = context.createGain();
        context.createMediaElementSource(element).connect(node).connect(context.destination);
        gain.current = node;
      } catch { return; }
    }
    if (gain.current) gain.current.gain.value = value;
  };
  /** When this file was last loaded again after a failed download. */
  const reloads = useRef<number[]>([]);
  useEffect(() => { problem.current = onProblem; logEvent.current = onEvent; });
  const report = (next: boolean) => {
    if (unsupported.current === next) return;
    unsupported.current = next;
    problem.current(next ? "unsupported" : null);
  };
  // Sound with no picture means the device cannot decode the video, often AV1 on older iPads.
  // A picture that turns up later clears the warning, so a slow first frame is not a lasting alarm.
  // The size is only known once the file's header has loaded; before that it reads 0 even for a fine
  // video, for example right after joining mid-video. So only sound playing on for three seconds with
  // a loaded header and still no picture counts.
  useEffect(() => {
    let noPicture = 0;
    let last = -1;
    const timer = setInterval(() => {
      const element = video.current;
      if (!element) return;
      if (element.videoWidth > 0) { noPicture = 0; report(false); return; }
      const advancing = !element.paused && element.currentTime > last + 0.5;
      last = element.currentTime;
      if (!advancing || element.readyState < HTMLMediaElement.HAVE_METADATA) { noPicture = 0; return; }
      if (++noPicture >= 3) report(true);
    }, 1000);
    return () => clearInterval(timer);
  }, [url]);

  // Explains what the browser is doing with the download, for the playback details panel.
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const at = () => fixed(element.currentTime);
    const ahead = () => { const range = bufferedAround(element); return range ? `${fixed(range.ahead)} s` : "nothing"; };
    const handlers: Record<string, () => string | null> = {
      loadedmetadata: () => `file info loaded: ${element.videoWidth}×${element.videoHeight}, ${fixed(element.duration)} s long`,
      waiting: () => `waiting for data at ${at()} s (downloaded ahead: ${ahead()})`,
      stalled: () => `download paused: the server sent nothing for a few seconds at ${at()} s`,
      playing: () => `playing from ${at()} s`,
      seeking: () => `jumping to ${at()} s`,
      seeked: () => `jump finished at ${at()} s (downloaded ahead: ${ahead()})`,
      ratechange: () => `speed ${element.playbackRate}×`,
      emptied: () => "player reset",
      error: () => `error ${element.error?.code ?? "?"}${element.error?.message ? `: ${element.error.message}` : ""}`,
    };
    const listeners = Object.entries(handlers).map(([name, describe]) => {
      const listener = () => { const text = describe(); if (text) logEvent.current(text); };
      element.addEventListener(name, listener);
      return [name, listener] as const;
    });
    return () => { for (const [name, listener] of listeners) element.removeEventListener(name, listener); };
  }, [url]);

  // Browsers without HLS of their own get it from hls.js, loaded only when a converted stream plays.
  useEffect(() => {
    const element = video.current;
    if (native || !element) return;
    let cancelled = false;
    void import("hls.js").then(({ default: Hls }) => {
      if (cancelled) return;
      if (!Hls.isSupported()) { report(true); return; }
      // No worker: the page's security policy allows none, and one video doesn't need it.
      const player = new Hls({ enableWorker: false, maxBufferLength: 60, backBufferLength: 30 });
      hlsPlayer.current = player;
      let mediaRecoveries = 0;
      player.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        logEvent.current(`HLS ${data.type}: ${data.details}`);
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) { setTimeout(() => player.startLoad(), 1000); return; }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries++ < 3) { player.recoverMediaError(); return; }
        report(true);
      });
      player.loadSource(url);
      player.attachMedia(element);
    }).catch(() => { if (!cancelled) report(true); });
    return () => { cancelled = true; hlsPlayer.current?.destroy(); hlsPlayer.current = null; };
  }, [url, native]);

  // Subtitles follow the room's subtitle button, on this device only.
  useEffect(() => {
    const tracks = video.current?.textTracks;
    if (!tracks || !subtitles.length) return;
    const chosen = preferredSubtitle(subtitles);
    for (let index = 0; index < tracks.length; index++) tracks[index]!.mode = captions && index === chosen ? "showing" : "disabled";
  }, [captions, subtitles]);

  useImperativeHandle(ref, () => ({
    play: () => {
      void video.current?.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "NotAllowedError") problem.current("blocked");
      });
    },
    pause: () => video.current?.pause(),
    seek: (seconds) => {
      const element = video.current;
      if (!element) return;
      // Before the stream's length is known a jump can be dropped (HLS above all), so it waits for it.
      if (element.readyState < HTMLMediaElement.HAVE_METADATA) { pendingSeek.current = seconds; return; }
      pendingSeek.current = null;
      element.currentTime = seconds;
    },
    setVolume: value => applyVolume(value),
    setRate: (rate) => { if (video.current && video.current.playbackRate !== rate) video.current.playbackRate = rate; },
    smoothRate: true,
    pictureInPicture: () => {
      const element = video.current as (HTMLVideoElement & { webkitSetPresentationMode?: (mode: string) => void }) | null;
      if (!element) return false;
      if (document.pictureInPictureEnabled && element.requestPictureInPicture) {
        if (document.pictureInPictureElement === element) void document.exitPictureInPicture();
        else void element.requestPictureInPicture().catch(() => {});
        return true;
      }
      if (element.webkitSetPresentationMode) { element.webkitSetPresentationMode("picture-in-picture"); return true; }
      return false;
    },
    isPlaying: () => Boolean(video.current && !video.current.paused && !video.current.ended),
    reloadNativeHls: () => {
      const element = video.current;
      if (!element || !native || !hls) return false;
      element.load();
      return true;
    },
    prime: (keepPlaying) => {
      const element = video.current;
      if (!element || !element.paused) return;
      // hls.js owns the element's source; load() would throw its stream away.
      if (element.readyState === HTMLMediaElement.HAVE_NOTHING && !hlsPlayer.current) element.load();
      // On a slow network play() settles late. Pausing then would stop a room that is playing.
      void element.play().then(() => { if (!keepPlaying) element.pause(); }).catch(() => {});
    },
    buffering: () => Boolean(video.current && !video.current.paused && video.current.readyState < HTMLMediaElement.HAVE_FUTURE_DATA),
    // A jump that waits for the stream already counts as done, so the room doesn't ask again.
    time: () => pendingSeek.current ?? video.current?.currentTime,
    duration: () => (video.current && Number.isFinite(video.current.duration) ? video.current.duration : undefined),
    stats: () => {
      const element = video.current;
      if (!element) return { state: "not loaded", rate: 1 };
      const range = bufferedAround(element);
      const quality = element.getVideoPlaybackQuality?.();
      const state = element.ended ? "ended" : element.paused ? "paused" : element.readyState < HTMLMediaElement.HAVE_FUTURE_DATA ? "waiting for data" : "playing";
      return {
        state: `${state} · ${READY_STATES[element.readyState] ?? element.readyState}`,
        ...(range ? { bufferedAhead: range.ahead, bufferedEnd: range.end } : { bufferedAhead: 0 }),
        resolution: element.videoWidth ? `${element.videoWidth}×${element.videoHeight}` : "no picture yet",
        ...(quality ? { droppedFrames: `${quality.droppedVideoFrames} of ${quality.totalVideoFrames}` } : {}),
        rate: element.playbackRate,
      };
    },
  }), []);
  useEffect(() => applyVolume(volume), [volume]);
  // preload="auto" lets the browser keep a generous buffer ahead of the play position.
  return <video ref={video} src={native ? url : undefined} crossOrigin={routable || crossOrigin ? "anonymous" : undefined} className="size-full bg-black object-contain" playsInline preload="auto" onEnded={onEnded}
    onLoadedMetadata={() => {
      const element = video.current;
      if (!element || pendingSeek.current === null) return;
      element.currentTime = pendingSeek.current;
      pendingSeek.current = null;
    }}
    onError={() => {
      const element = video.current;
      if (!element || hlsPlayer.current) return;
      // A failure after the picture showed is a network or server problem, or a download link that
      // expired. Loading again asks the link for a fresh download; the sync loop then puts the video
      // back at the room's position and starts it. A few tries, then the stall notice takes over.
      if (element.videoWidth > 0 || element.error?.code === MediaError.MEDIA_ERR_NETWORK) {
        const now = Date.now();
        reloads.current = reloads.current.filter(at => now - at < RELOAD_WINDOW_MS);
        if (reloads.current.length >= MAX_RELOADS) return;
        reloads.current.push(now);
        logEvent.current(`download failed (error ${element.error?.code ?? "?"}); loading it again`);
        setTimeout(() => video.current?.load(), 1000 * reloads.current.length);
        return;
      }
      if (element.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED || element.error?.code === MediaError.MEDIA_ERR_DECODE) report(true);
    }}>
    {subtitles.map(track => <track key={track.src} kind="subtitles" src={track.src} label={track.label} {...(track.language ? { srcLang: track.language } : {})} />)}
  </video>;
}

const YOUTUBE_ORIGIN = "https://www.youtube-nocookie.com";
type YouTubeInfo = { currentTime?: number; duration?: number; playerState?: number; videoLoadedFraction?: number; playbackQuality?: string };
const YOUTUBE_STATES: Record<number, string> = { [-1]: "not started", 0: "ended", 1: "playing", 2: "paused", 3: "buffering", 5: "ready" };

/** Controls the embed through the IFrame API message protocol, so the page loads no third-party script. */
/** YouTube player states: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued. */
const NOT_STARTED = new Set([-1, 5]);
/** A file whose download fails is loaded again at most this often within the window. */
const MAX_RELOADS = 3;
const RELOAD_WINDOW_MS = 2 * 60_000;
const START_PATIENCE_MS = 5000;
const JUMP_PATIENCE_MS = 10_000;

function YouTubePlayer({ videoId, volume, captions, onEnded, onProblem, onEvent, ref }: Omit<PlayerProps, "item"> & { videoId: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const state = useRef({ time: 0, timeAt: 0, duration: 0, playerState: -1, ready: false, rate: 1, pendingSeek: 0, lastSeekTarget: -1, playRequestedAt: 0, lastPlayAt: 0, started: false, loadingSince: 0, reported: false, loaded: 0, quality: "" });
  const ended = useRef(onEnded);
  const problem = useRef(onProblem);
  const logEvent = useRef(onEvent);
  const volumeRef = useRef(volume);
  const captionsRef = useRef(captions);
  useEffect(() => { ended.current = onEnded; problem.current = onProblem; logEvent.current = onEvent; volumeRef.current = volume; captionsRef.current = captions; });

  // iPhone and iPad refuse a scripted start. If the video stays unstarted, ask for a tap inside it.
  useEffect(() => {
    const timer = setInterval(() => {
      const current = state.current;
      // Once a video has played, a later unstarted state is only a jump loading, never a refusal.
      if (current.reported || current.started || !current.ready || !current.playRequestedAt) return;
      // A refused start reads as unstarted, or on iPad as paused although only play was asked for since.
      if ((NOT_STARTED.has(current.playerState) || (current.playerState === 2 && current.lastPlayAt > 0)) && Date.now() - current.playRequestedAt > START_PATIENCE_MS + 1000) {
        current.reported = true;
        problem.current("needs-tap");
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [videoId]);

  const command = (func: string, args: unknown[] = []) => {
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args, id: 1, channel: "widget" }), YOUTUBE_ORIGIN);
  };
  /** Older players name the subtitle module "cc", newer ones "captions". */
  const applyCaptions = (on: boolean) => {
    for (const module of ["captions", "cc"]) command(on ? "loadModule" : "unloadModule", [module]);
  };

  // The frame reloads whenever the browser re-creates it, for example after it moves in the page.
  // Every load starts a fresh player, so the handshake starts over and pending settings are sent again.
  const listen = useRef<ReturnType<typeof setInterval>>(undefined);
  const handshake = () => {
    clearInterval(listen.current);
    const current = state.current;
    current.ready = false;
    current.playerState = -1;
    current.reported = false;
    current.playRequestedAt = 0;
    current.lastPlayAt = 0;
    current.started = false;
    // A fresh player runs at normal speed; the sync loop asks for the room's speed again once it is ready.
    current.rate = 1;
    current.lastSeekTarget = -1;
    listen.current = setInterval(() => {
      if (state.current.ready) { clearInterval(listen.current); return; }
      frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), YOUTUBE_ORIGIN);
    }, 250);
  };

  useEffect(() => {
    handshake();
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
        applyCaptions(captionsRef.current);
      }
      const previous = current.playerState;
      if (message.event === "onStateChange" && typeof message.info === "number") current.playerState = message.info;
      // The first message carries the full state (duration included); later ones only what changed.
      if ((message.event === "infoDelivery" || message.event === "initialDelivery") && message.info && typeof message.info === "object") {
        const info = message.info as YouTubeInfo;
        if (typeof info.currentTime === "number") { current.time = info.currentTime; current.timeAt = Date.now(); }
        if (typeof info.duration === "number" && info.duration > 0) current.duration = info.duration;
        if (typeof info.playerState === "number") current.playerState = info.playerState;
        if (typeof info.videoLoadedFraction === "number") current.loaded = info.videoLoadedFraction;
        if (typeof info.playbackQuality === "string" && info.playbackQuality !== current.quality) {
          current.quality = info.playbackQuality;
          logEvent.current(`YouTube quality: ${info.playbackQuality}`);
        }
      }
      if (current.playerState !== previous) {
        logEvent.current(`YouTube ${YOUTUBE_STATES[current.playerState] ?? `state ${current.playerState}`} at ${fixed(current.time)} s`);
      }
      if (current.playerState === 1) current.started = true;
      if (current.playerState === -1 && previous !== -1) current.loadingSince = Date.now();
      if (current.playerState === 0 && previous !== 0) ended.current();
      // YouTube may turn subtitles back on when a video starts, so the choice is applied again.
      if (current.playerState === 1 && previous !== 1) applyCaptions(captionsRef.current);
    };
    window.addEventListener("message", receive);
    return () => { clearInterval(listen.current); window.removeEventListener("message", receive); };
  }, [videoId]);

  useEffect(() => { if (state.current.ready) command("setVolume", [Math.round(volume * 100)]); }, [volume]);
  useEffect(() => { if (state.current.ready) applyCaptions(captions); }, [captions]);

  /**
   * After the first start, unstarted means a jump is still loading. It counts as buffering for a while,
   * then as stopped, so a load that never finishes gets another play.
   */
  const loadingJump = () => {
    const current = state.current;
    return current.started && current.playerState === -1 && Date.now() - current.loadingSince < JUMP_PATIENCE_MS;
  };

  useImperativeHandle(ref, () => ({
    play: () => {
      const current = state.current;
      const now = Date.now();
      // Before the handshake the command would be lost. The sync loop asks again every half second.
      if (!current.ready) return;
      // Loading a jump can take seconds, and YouTube stays unstarted or buffering meanwhile.
      // Repeating play then interrupts the load and can leave the embed stuck, so wait it out.
      if (current.playerState !== 2 && current.playerState !== 0 && now - current.lastPlayAt < START_PATIENCE_MS) return;
      current.lastPlayAt = now;
      if (!current.playRequestedAt) current.playRequestedAt = now;
      logEvent.current("asked YouTube to play");
      command("playVideo");
      if (current.pendingSeek > 0.5 && NOT_STARTED.has(current.playerState)) command("seekTo", [current.pendingSeek, true]);
      current.pendingSeek = 0;
    },
    pause: () => { state.current.lastPlayAt = 0; command("pauseVideo"); },
    seek: (seconds) => {
      const current = state.current;
      // A paused YouTube video shows the keyframe nearest the target, so it never reads back exactly
      // where it was sent. Sending the same target again would only reload the frame, every second.
      if (current.playerState === 2 && Math.abs(seconds - current.lastSeekTarget) < 0.5) return;
      current.time = seconds;
      current.timeAt = Date.now();
      // Until the player is ready, and before the first start, the seek waits for the next play.
      if (!current.ready) { current.pendingSeek = seconds; return; }
      current.lastSeekTarget = seconds;
      // seekTo starts an unstarted or cued video, so the seek waits for the next play instead.
      if (NOT_STARTED.has(current.playerState) && !current.started) { current.pendingSeek = seconds; return; }
      command("seekTo", [seconds, true]);
    },
    setVolume: (value) => command("setVolume", [Math.round(value * 100)]),
    setRate: (rate) => {
      // Not cached before the handshake, so the speed is really applied once the player can hear it.
      if (!state.current.ready || state.current.rate === rate) return;
      state.current.rate = rate;
      command("setPlaybackRate", [rate]);
    },
    smoothRate: false,
    pictureInPicture: () => false,
    // Buffering counts as playing, so the room does not send play again while the video loads.
    isPlaying: () => state.current.playerState === 1 || state.current.playerState === 3 || (loadingJump() && state.current.lastPlayAt > 0),
    buffering: () => state.current.playerState === 3 || loadingJump(),
    prime: () => {},
    time: () => {
      const current = state.current;
      if (!current.ready || !current.timeAt) return undefined;
      return current.time + (current.playerState === 1 ? (current.rate * (Date.now() - current.timeAt)) / 1000 : 0);
    },
    duration: () => state.current.duration || undefined,
    stats: () => {
      const current = state.current;
      const end = current.loaded * current.duration;
      const time = current.time + (current.playerState === 1 ? (current.rate * (Date.now() - current.timeAt)) / 1000 : 0);
      return {
        state: current.ready ? (YOUTUBE_STATES[current.playerState] ?? `state ${current.playerState}`) : "connecting to YouTube",
        ...(current.duration ? { bufferedAhead: Math.max(0, end - time), bufferedEnd: end } : {}),
        ...(current.quality ? { resolution: current.quality } : {}),
        rate: current.rate,
      };
    },
  }), []);

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const src = `${YOUTUBE_ORIGIN}/embed/${encodeURIComponent(videoId)}?enablejsapi=1&controls=0&disablekb=1&playsinline=1&rel=0&iv_load_policy=3&origin=${encodeURIComponent(origin)}`;
  return (
    <iframe
      ref={frame}
      key={videoId}
      onLoad={handshake}
      src={src}
      title="YouTube video"
      className="size-full border-0 bg-black"
      allow="autoplay; encrypted-media; picture-in-picture"
      // YouTube refuses to play embeds that send no referrer. Only this site's origin is sent.
      referrerPolicy="strict-origin-when-cross-origin"
    />
  );
}
