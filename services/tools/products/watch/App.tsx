import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type * as React from "react";
import { Activity as ActivityIcon, ArrowUp, ExternalLink, RefreshCw, Check, Columns2, Link2, ListPlus, Captions, PictureInPicture2, X, Maximize, MessageSquare, Minimize, Pause, Pencil, Play, RectangleHorizontal, Send, Share2, SkipForward, Trash2, Users, Video, VideoOff, MessageSquareText, MicOff, PhoneOff, Volume2, VolumeX } from "lucide-react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Input } from "../../platform/ui/components/ui/input.js";
import { formatTime, originalLink, positionAt, splitLinks, youtubeIdOf, type PlayedItem, type QueueItem, type RoomEvent } from "./domain.js";
import { roomRequest, useLocalVolume, usePresence, useRoom, useViewerName, type ChatMessage, type Viewer } from "./client.js";
import { Player, type PlayerHandle, type PlayerProblem } from "./players.js";
import { useCall } from "./call.js";
import { CallDock } from "./CallDock.js";
import { CommentsPanel, useEndComments } from "./CommentsPanel.js";

const SYNC_INTERVAL_MS = 500;
/** Beyond this drift a viewer jumps back into sync. Below it, a small speed change closes the gap. */
const DRIFT_SECONDS = 6;
/** Drift that is not worth correcting. */
const IN_SYNC_SECONDS = 0.35;
const YOUTUBE_DRIFT_SECONDS = 2.5;
/** After a correction the player gets this long to settle before the next one. */
const SEEK_GRACE_MS = 4000;
/** How long a playing video may make no progress before the viewer is told and offered fixes. */
const STALL_MS = 8000;
/** Speeding up to catch up drains the download faster, so it only happens with this much video in hand. */
const CATCH_UP_BUFFER_SECONDS = 10;
const DEBUG_LOG_LIMIT = 200;
const SEEK_STEP_SECONDS = 10;
const LAYOUT_KEY = "watch-together:layout";
const CAPTIONS_KEY = "watch-together:captions";
/** A chat message that is exactly one of these floats over the video instead of joining the chat. */
const REACTIONS = ["👍", "😂", "😮", "❤️", "🔥", "👏"] as const;
const isReaction = (text: string) => (REACTIONS as readonly string[]).includes(text);
/** Over the video, each chat line stays this long after it arrives on this device, like a stream chat. */
const CHAT_OVERLAY_MS = 8000;
/** In the last this many seconds of a video, its YouTube comments open by themselves (when enabled). */
const END_COMMENTS_SECONDS = 45;
const CHAT_OVERLAY_LINES = 4;
/** Messages older than this when they arrive (a backlog after reconnecting) stay in the chat list only. */
const CHAT_BACKLOG_MS = 60_000;

/** Opening /watch makes a new room and moves into it. */
export function NewRoomPage() {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const started = useRef(-1);
  useEffect(() => {
    if (started.current === attempt) return;
    started.current = attempt;
    roomRequest("", { method: "POST", body: "{}" })
      .then(room => window.location.replace(`/watch/r/${room.token}`))
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "The room could not be created."));
  }, [attempt]);
  return (
    <Shell>
      <div className="mx-auto mt-24 max-w-sm text-center">
        <h1 className="text-xl font-semibold">Watch Together</h1>
        {error ? (
          <>
            <p className="mt-2 text-sm text-destructive">{error}</p>
            <Button className="mt-4" onClick={() => { setError(null); setAttempt(value => value + 1); }}>Try again</Button>
          </>
        ) : <p className="mt-2 text-sm text-muted-foreground">Opening a new room…</p>}
      </div>
    </Shell>
  );
}

export function RoomPage({ token }: { token: string }) {
  const [name, setName] = useViewerName();
  const { room, gone, offline, notice, send, say, clockOffset } = useRoom(token, name);
  const [sessionId] = useState(() => crypto.randomUUID());
  const call = useCall(token, sessionId, room?.viewers ?? []);
  usePresence(token, name, sessionId, call.state);
  const player = useRef<PlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [joined, setJoined] = useState(false);
  const [volume, setVolume] = useLocalVolume();
  const [muted, setMuted] = useState(false);
  // The movie gets quieter while someone in the call talks, so voices carry over it.
  const othersTalking = call.peers.some(peer => call.speaking.has(peer.id));
  const playerVolume = muted ? 0 : othersTalking ? volume * 0.35 : volume;
  const [theater, setTheater] = useTheater();
  const [clock, setClock] = useState({ time: 0, duration: 0, behind: 0 });
  /** Set while this viewer's player has made no progress for STALL_MS although the room plays. */
  const [stall, setStall] = useState<{ seconds: number; at: number; roomAt: number } | null>(null);
  const progress = useRef({ time: -1, at: 0 });
  /** Bumped to rebuild the player from scratch, which unsticks a wedged embed or download. */
  const [reloadKey, setReloadKey] = useState(0);
  const lastPointer = useRef({ x: -1, y: -1 });
  const [details, setDetails] = useState(false);
  /** The YouTube comments on show, and which queue item they belong to. */
  const [comments, setComments] = useState<{ itemId: string; videoId: string; title: string } | null>(null);
  const [endComments, setEndComments] = useEndComments();
  const commentsOpenedFor = useRef<string | null>(null);
  /** What happened to this viewer's playback and why, newest last, for the playback details panel. */
  const debugLog = useRef<{ at: number; text: string }[]>([]);
  const counts = useRef({ jumps: 0, waits: 0, stalls: 0 });
  const lastPlayNote = useRef(0);
  const stallNoted = useRef(false);
  const note = useCallback((text: string) => {
    if (text.startsWith("waiting for data") || text === "YouTube buffering" || text.startsWith("YouTube buffering")) counts.current.waits++;
    debugLog.current.push({ at: Date.now(), text });
    if (debugLog.current.length > DEBUG_LOG_LIMIT) debugLog.current.splice(0, debugLog.current.length - DEBUG_LOG_LIMIT);
  }, []);
  const [scrub, setScrub] = useState<number | null>(null);
  const [startsIn, setStartsIn] = useState(0);
  const [problem, setProblem] = useState<{ itemId: string; kind: PlayerProblem } | null>(null);
  /** The embed needs a tap inside itself, so the layer that normally covers it steps aside. */
  const [embedTap, setEmbedTap] = useState(false);
  const [fullscreenChat, setFullscreenChat] = useState(false);
  const [captions, setCaptions] = useCaptions();
  const [realFullscreen, setRealFullscreen] = useState(false);
  /** Fills the browser window when the browser refuses real fullscreen. */
  const [windowFill, setWindowFill] = useState(false);
  /** The one-line message bar inside the player, for writing without leaving full screen. */
  const [composing, setComposing] = useState(false);
  /** When this viewer last typed into a field inside the player. */
  const typedAt = useRef(0);
  const isFullscreen = realFullscreen || windowFill;
  const [chrome, setChrome] = useState(true);
  const [flash, setFlash] = useState<{ text: string; side: "left" | "right" | "center"; key: number } | null>(null);
  const chromeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tap = useRef<{ at: number; zone: "left" | "middle" | "right"; seeking: boolean; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const hold = useRef<{ timer?: ReturnType<typeof setTimeout>; active: boolean; suppressClick: boolean }>({ active: false, suppressClick: false });
  const endedFor = useRef<string | null>(null);
  const lastSeek = useRef(0);

  const state = room?.state;
  const current = state?.nowPlaying ?? null;
  const latestPlayback = state?.playback;
  // Chat, presence and quiet polls deliver a fresh copy of the same playback. Keeping the old one
  // when nothing in it changed stops those from restarting the sync loop and its stall timer.
  const playbackKey = latestPlayback ? `${latestPlayback.itemId}|${latestPlayback.playing}|${latestPlayback.position}|${latestPlayback.updatedAt}|${latestPlayback.rate ?? 1}` : "";
  const playback = useMemo(() => latestPlayback, [playbackKey]);
  const roomTime = useCallback(() => (playback ? positionAt(playback, Date.now() + clockOffset.current) : 0), [playback, clockOffset]);

  const finish = useCallback(() => {
    // An out-of-date view (offline, or a paused room) must never end the video for everyone.
    if (!current || endedFor.current === current.id || offline || !playback?.playing) return;
    endedFor.current = current.id;
    const duration = player.current?.duration();
    void send({ type: "next", itemId: current.id, ended: true, ...(duration ? { duration } : {}) }).then(sent => {
      // A report lost to a network error is sent again on a later tick.
      if (!sent && endedFor.current === current.id) setTimeout(() => { if (endedFor.current === current.id) endedFor.current = null; }, 3000);
    });
  }, [current, send, offline, playback?.playing]);

  // Every viewer follows the room: same video, same play state, same position.
  useEffect(() => {
    if (!current || !playback) return;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    progress.current = { time: -1, at: 0 };
    const sync = () => {
      const handle = player.current;
      if (!handle) return;
      const expected = roomTime();
      if (!joined) setStall(null);
      const duration = handle.duration() ?? 0;
      const serverNow = Date.now() + clockOffset.current;
      // During the lead-in every player waits at the start position and fills its buffer.
      const leadIn = playback.playing && serverNow < playback.updatedAt;
      if (joined) {
        const actual = handle.time();
        if (leadIn || !playback.playing) {
          progress.current = { time: -1, at: 0 };
          setStall(null);
          if (handle.isPlaying()) handle.pause();
          handle.setRate(1);
          if (actual !== undefined && !handle.buffering() && Math.abs(actual - expected) > IN_SYNC_SECONDS && Date.now() - lastSeek.current > 1000) {
            lastSeek.current = Date.now();
            note(`sync: moved to ${expected.toFixed(1)} s to match the paused room (was at ${actual.toFixed(1)} s)`);
            handle.seek(expected);
          }
        } else {
          if (!handle.isPlaying()) {
            // Start at the room's position, so the player loads once instead of starting early and jumping.
            if (actual !== undefined && Math.abs(expected - actual) > IN_SYNC_SECONDS && Date.now() - lastSeek.current > SEEK_GRACE_MS) {
              lastSeek.current = Date.now();
              counts.current.jumps++;
              note(`sync: player was stopped at ${actual.toFixed(1)} s; starting it at the room's ${expected.toFixed(1)} s`);
              handle.seek(duration ? Math.min(expected, duration) : expected);
            }
            if (Date.now() - lastPlayNote.current > 5000) { lastPlayNote.current = Date.now(); note("sync: room is playing but this player is not, so it was told to play"); }
            handle.play();
          } else if (embedTap) setEmbedTap(false);
          const drift = actual === undefined ? 0 : expected - actual;
          const settled = Date.now() - lastSeek.current > SEEK_GRACE_MS && !handle.buffering();
          const base = playback.rate ?? 1;
          // YouTube re-buffers on speed changes, so it seeks sooner and never nudges.
          const limit = handle.smoothRate ? DRIFT_SECONDS : YOUTUBE_DRIFT_SECONDS;
          const ahead = handle.stats().bufferedAhead;
          if (settled && Math.abs(drift) > limit) {
            lastSeek.current = Date.now();
            counts.current.jumps++;
            note(`sync: ${Math.abs(drift).toFixed(1)} s ${drift > 0 ? "behind" : "ahead of"} the room, jumped to ${expected.toFixed(1)} s${ahead !== undefined ? ` (had ${ahead.toFixed(1)} s downloaded ahead)` : ""}`);
            handle.setRate(base);
            handle.seek(duration ? Math.min(expected, duration) : expected);
          } else if (handle.buffering() || !handle.smoothRate) {
            handle.setRate(base);
          } else {
            // Catch up or ease back gently, so the buffer is never thrown away by a jump.
            // Never speed up on a thin buffer: it would run dry and wait again, over and over.
            const thin = drift > 0 && ahead !== undefined && ahead < CATCH_UP_BUFFER_SECONDS;
            const nudge = Math.abs(drift) <= IN_SYNC_SECONDS || thin ? 1 : drift > 0 ? 1.25 : 0.75;
            handle.setRate(Math.min(2, Math.max(0.25, base * nudge)));
          }
          // Reports a player that stopped moving, so the viewer can act instead of waiting forever.
          const now = Date.now();
          // Only steady forward playback counts; the jumps this loop makes while catching up do not.
          const step = actual === undefined ? 0 : actual - progress.current.time;
          if (!progress.current.at) progress.current = { time: actual ?? -1, at: now };
          else if (actual !== undefined && step > 0.1 && step < 3) progress.current = { time: actual, at: now };
          else if (actual !== undefined) progress.current = { ...progress.current, time: actual };
          const stuckFor = now - progress.current.at;
          const nextStall = stuckFor > STALL_MS ? { seconds: Math.floor(stuckFor / 1000), at: actual ?? 0, roomAt: expected } : null;
          if (!nextStall) stallNoted.current = false;
          else if (!stallNoted.current) {
            stallNoted.current = true;
            counts.current.stalls++;
            note(`stuck: no progress for ${Math.round(stuckFor / 1000)} s at ${(actual ?? 0).toFixed(1)} s (${ahead !== undefined ? `${ahead.toFixed(1)} s downloaded ahead` : "download unknown"})`);
          }
          setStall(previous => (previous?.seconds === nextStall?.seconds ? previous : nextStall));
          // A viewer whose tab slept past the end still moves the room on.
          if (duration > 0 && expected > duration + 3) finish();
        }
      }
      if (leadIn) {
        clearTimeout(startTimer);
        startTimer = setTimeout(sync, Math.max(0, playback.updatedAt - serverNow) + 10);
      }
      const actual = joined ? handle.time() : undefined;
      const behind = joined && playback.playing && !leadIn && actual !== undefined ? Math.round(expected - actual) : 0;
      setClock({ time: Math.min(actual ?? expected, duration || Infinity), duration, behind });
      setStartsIn(leadIn ? Math.ceil((playback.updatedAt - serverNow) / 1000) : 0);
    };
    sync();
    const timer = setInterval(sync, SYNC_INTERVAL_MS);
    return () => { clearInterval(timer); clearTimeout(startTimer); };
  }, [joined, current, playback, roomTime, finish, clockOffset, embedTap, note]);

  // Seeks and play changes from others apply at once, not after the grace period.
  useEffect(() => { lastSeek.current = 0; }, [playback?.updatedAt, playback?.playing, playback?.position]);
  const playingNow = playback?.playing;
  const positionNow = playback?.position;
  const rateNow = playback?.rate;
  useEffect(() => {
    if (positionNow === undefined) return;
    note(`room: ${playingNow ? "playing" : "paused"} from ${positionNow.toFixed(1)} s${rateNow && rateNow !== 1 ? ` at ${rateNow}×` : ""}`);
  }, [playingNow, positionNow, rateNow, playback?.updatedAt, note]);
  const titleNow = current?.title;
  useEffect(() => { if (titleNow) note(`room: now showing ${titleNow}`); }, [current?.id, titleNow, note]);

  useEffect(() => {
    document.title = current ? `${playback?.playing ? "▶" : "❚❚"} ${current.title} · Watch Together` : "Watch Together";
  }, [current, playback?.playing]);

  /** Shows the player controls and hides them again after a quiet moment. */
  const chromeVisible = useRef(true);
  const showChrome = useCallback(() => {
    chromeVisible.current = true;
    setChrome(true);
    clearTimeout(chromeTimer.current);
    chromeTimer.current = setTimeout(() => { chromeVisible.current = false; setChrome(false); }, 3500);
  }, []);
  const hideChrome = useCallback(() => {
    clearTimeout(chromeTimer.current);
    chromeVisible.current = false;
    setChrome(false);
  }, []);
  const join = useCallback(() => {
    player.current?.prime();
    setJoined(true);
    showChrome();
  }, [showChrome]);
  const togglePlay = useCallback(() => {
    if (!playback || !current) return;
    if (!joined) join();
    void send({ type: playback.playing ? "pause" : "play", position: roomTime(), itemId: current.id });
  }, [playback, current, send, roomTime, joined, join]);
  const seekBy = useCallback((delta: number) => {
    if (!current) return;
    const duration = clock.duration || Infinity;
    void send({ type: "seek", position: Math.max(0, Math.min(roomTime() + delta, duration - 1)), itemId: current.id });
  }, [current, clock.duration, roomTime, send]);
  /**
   * Real fullscreen where the browser allows it. Where it refuses (an embedded browser, iPhone with a
   * YouTube video), the player fills the window instead and switches to the same fullscreen layout.
   */
  const fullscreen = useCallback(() => {
    if (windowFill) { setWindowFill(false); return; }
    if (document.fullscreenElement) { void document.exitFullscreen(); return; }
    const element = stage.current as (HTMLDivElement & { webkitRequestFullscreen?: () => void }) | null;
    const fallback = () => { setWindowFill(true); };
    if (element && document.fullscreenEnabled && element.requestFullscreen) {
      void element.requestFullscreen().catch(fallback);
      // Some embedded browsers neither enter fullscreen nor report an error.
      setTimeout(() => { if (!document.fullscreenElement) fallback(); }, 1000);
      return;
    }
    if (element?.webkitRequestFullscreen) {
      element.webkitRequestFullscreen();
      return;
    }
    // iPhone has no element fullscreen. Its own video player would hide the chat and reactions,
    // so the room fills the window instead.
    fallback();
  }, [windowFill]);
  const skip = useCallback(() => { if (current) void send({ type: "next", itemId: current.id }); }, [current, send]);
  /** Throws this viewer's player away and loads the video again at the room's position. */
  const reloadVideo = () => {
    setStall(null);
    setProblem(null);
    setEmbedTap(false);
    lastSeek.current = 0;
    progress.current = { time: -1, at: 0 };
    setReloadKey(value => value + 1);
  };
  /** Jumps this viewer's player to where the room is, which often frees a stalled buffer. */
  const catchUp = () => {
    const handle = player.current;
    if (!handle) return;
    progress.current = { time: -1, at: 0 };
    setStall(null);
    lastSeek.current = Date.now();
    handle.seek(roomTime());
    handle.play();
  };

  useEffect(() => { player.current?.setVolume(playerVolume); }, [playerVolume, current]);

  useEffect(() => {
    const change = () => {
      const element = document.fullscreenElement ?? (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement ?? null;
      const inside = element === stage.current && stage.current !== null;
      setRealFullscreen(previous => {
        // A browser may drop full screen while someone types (Esc in a field, or a keyboard guard on
        // iPad). The player then keeps filling the window, so writing doesn't throw them out.
        if (previous && !inside && (isTypingIn(stage.current) || Date.now() - typedAt.current < 1500)) setWindowFill(true);
        return inside;
      });
    };
    document.addEventListener("fullscreenchange", change);
    document.addEventListener("webkitfullscreenchange", change);
    return () => { document.removeEventListener("fullscreenchange", change); document.removeEventListener("webkitfullscreenchange", change); };
  }, []);

  // Escape leaves the window-filling mode, as it leaves real fullscreen. The page behind it does not scroll.
  useEffect(() => {
    if (!windowFill) return;
    // A field or panel that used Escape for itself (closing, leaving the field) has marked it handled.
    const leave = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) setWindowFill(false); };
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    window.addEventListener("keydown", leave);
    return () => { window.removeEventListener("keydown", leave); document.documentElement.style.overflow = overflow; };
  }, [windowFill]);


  const showFlash = useCallback((text: string, side: "left" | "right" | "center") => {
    setFlash({ text, side, key: Date.now() });
    setTimeout(() => setFlash(value => (value && Date.now() - value.key >= 650 ? null : value)), 700);
  }, []);

  const setRoomRate = useCallback((rate: number) => {
    if (current) void send({ type: "rate", rate, position: roomTime(), itemId: current.id });
  }, [current, send, roomTime]);

  /** Press and hold plays everyone at 2×, as on YouTube. Letting go returns to normal speed. */
  const startHold = useCallback((event: React.PointerEvent) => {
    if (!joined || !playback?.playing || (event.pointerType === "mouse" && event.button !== 0)) return;
    clearTimeout(hold.current.timer);
    hold.current.timer = setTimeout(() => {
      hold.current.active = true;
      hold.current.suppressClick = true;
      showFlash("2× ▶▶", "center");
      setRoomRate(2);
    }, 500);
  }, [joined, playback?.playing, setRoomRate, showFlash]);
  const endHold = useCallback(() => {
    clearTimeout(hold.current.timer);
    if (!hold.current.active) return;
    hold.current.active = false;
    setRoomRate(1);
  }, [setRoomRate]);

  /**
   * One tap or click joins. After that, a single click or tap shows the controls (a tap on shown
   * controls hides them), a double tap on the left or right third jumps 10 s, and a double tap in
   * the middle toggles fullscreen. Nothing pauses everyone by accident.
   */
  const stageClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    if (hold.current.suppressClick) { hold.current.suppressClick = false; return; }
    if (!joined) { join(); return; }
    const pointer = (event.nativeEvent as PointerEvent).pointerType || (event.detail === 0 ? "keyboard" : "mouse");
    if (pointer === "keyboard") { togglePlay(); return; }
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    const zone = x < 1 / 3 ? "left" : x > 2 / 3 ? "right" : "middle";
    const now = Date.now();
    const previous = tap.current;
    if (previous && now - previous.at < 320 && previous.zone === zone) {
      clearTimeout(previous.timer);
      tap.current = { at: now, zone, seeking: true };
      if (zone === "middle") { tap.current = null; fullscreen(); return; }
      seekBy(zone === "left" ? -SEEK_STEP_SECONDS : SEEK_STEP_SECONDS);
      showFlash(zone === "left" ? `◀◀ ${SEEK_STEP_SECONDS} s` : `${SEEK_STEP_SECONDS} s ▶▶`, zone);
      return;
    }
    tap.current = {
      at: now, zone, seeking: false,
      // Wait to see whether a second tap follows, so a double click never pauses everyone first.
      // A click or tap on the picture toggles the controls, so clicking anything but a control hides them.
      timer: setTimeout(() => {
        tap.current = null;
        if (chromeVisible.current) hideChrome();
        else showChrome();
      }, 320),
    };
  }, [joined, join, togglePlay, fullscreen, seekBy, showFlash, showChrome, hideChrome]);

  // A click anywhere outside the player hides its controls too.
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (chromeVisible.current && stage.current && !stage.current.contains(event.target as Node)) hideChrome();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [hideChrome]);

  // Lock screen, headphone and media key controls on phones and desktops.
  useEffect(() => {
    // Only a viewer who joined playback answers media keys, so a background tab cannot pause everyone.
    if (!("mediaSession" in navigator) || !current || !joined) return;
    const session = navigator.mediaSession;
    const artwork = current.source.kind === "youtube" ? [{ src: `https://i.ytimg.com/vi/${current.source.videoId}/hqdefault.jpg`, sizes: "480x360", type: "image/jpeg" }] : [];
    try { session.metadata = new MediaMetadata({ title: current.title, artist: "Watch Together", artwork }); } catch { /* unsupported */ }
    session.playbackState = playback?.playing ? "playing" : "paused";
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => { if (!playback?.playing) togglePlay(); }],
      ["pause", () => { if (playback?.playing) togglePlay(); }],
      ["nexttrack", skip],
      ["seekbackward", () => seekBy(-SEEK_STEP_SECONDS)],
      ["seekforward", () => seekBy(SEEK_STEP_SECONDS)],
    ];
    for (const [action, handler] of handlers) { try { session.setActionHandler(action, handler); } catch { /* unsupported action */ } }
    return () => { for (const [action] of handlers) { try { session.setActionHandler(action, null); } catch { /* unsupported action */ } } };
  }, [current, joined, playback?.playing, togglePlay, skip, seekBy]);

  const currentVideoId = current ? youtubeIdOf(current) : null;
  const closeComments = useCallback(() => setComments(null), []);
  const openComments = useCallback(() => {
    if (!current || !currentVideoId) return;
    commentsOpenedFor.current = current.id;
    setComments(open => (open?.itemId === current.id ? null : { itemId: current.id, videoId: currentVideoId, title: current.title }));
  }, [current, currentVideoId]);
  // Near the end of a video its comments open once, like the end screen of a YouTube video. They stay
  // open after the last video ends; the next video closes them.
  const nearEnd = clock.duration > 0 && clock.duration - clock.time <= END_COMMENTS_SECONDS && clock.time > 0;
  useEffect(() => {
    if (!endComments || !joined || !nearEnd || !current || !currentVideoId || commentsOpenedFor.current === current.id) return;
    commentsOpenedFor.current = current.id;
    setComments({ itemId: current.id, videoId: currentVideoId, title: current.title });
  }, [endComments, joined, nearEnd, current, currentVideoId]);
  useEffect(() => {
    if (current) setComments(open => (open && open.itemId !== current.id ? null : open));
  }, [current]);

  useShortcuts({
    " ": togglePlay, k: togglePlay,
    ArrowLeft: () => seekBy(-SEEK_STEP_SECONDS), j: () => seekBy(-SEEK_STEP_SECONDS),
    ArrowRight: () => seekBy(SEEK_STEP_SECONDS), l: () => seekBy(SEEK_STEP_SECONDS),
    n: skip, f: fullscreen, m: () => setMuted(value => !value), t: () => setTheater(!theater),
    c: () => setFullscreenChat(value => !value),
    d: () => setDetails(value => !value),
    Enter: () => { if (joined) setComposing(true); },
  });

  if (gone) {
    return (
      <Shell>
        <div className="mx-auto mt-24 max-w-sm text-center">
          <h1 className="text-xl font-semibold">This room is gone</h1>
          <p className="mt-2 text-sm text-muted-foreground">Rooms close after 7 days without activity.</p>
          <Button nativeButton={false} className="mt-4" render={<a href="/watch" />}>Start a new room</Button>
        </div>
      </Shell>
    );
  }
  if (!room || !state || !playback) return <Shell><p className="mt-24 text-center text-sm text-muted-foreground">Joining the room…</p></Shell>;

  const shownTime = scrub ?? clock.time;
  const commitScrub = () => {
    if (scrub === null) return;
    void send({ type: "seek", position: scrub, ...(current ? { itemId: current.id } : {}) });
    setScrub(null);
  };
  const playLabel = playback.playing ? "Pause for everyone" : "Play for everyone";
  const touchButton = "size-11 text-white hover:bg-white/15 hover:text-white sm:size-9";
  // Controls always fade after a quiet moment, paused or not; a tap or mouse move brings them back.
  const controlsShown = chrome || scrub !== null;
  const isYouTube = current?.source.kind === "youtube";

  const controlsBar = (
    <>
      <input
          type="range"
          aria-label="Position"
          className="h-6 w-full accent-white disabled:opacity-40"
          min={0}
          max={Math.max(clock.duration, 1)}
          step={1}
          value={Math.min(shownTime, Math.max(clock.duration, 1))}
          disabled={!current || !clock.duration}
          onChange={event => setScrub(Number(event.target.value))}
          onPointerUp={commitScrub}
          onKeyUp={commitScrub}
          onBlur={commitScrub}
        />
        <div className="flex items-center gap-1.5 sm:gap-2">
          <Button variant="ghost" size="icon" className={touchButton} aria-label={playLabel} disabled={!current} onClick={togglePlay}>
            {playback.playing ? <Pause /> : <Play />}
          </Button>
          <Button variant="ghost" size="icon" className={touchButton} aria-label="Skip to the next video" disabled={!current} onClick={skip}>
            <SkipForward />
          </Button>
          <span className="text-xs tabular-nums text-white/80">{formatTime(shownTime)} / {clock.duration ? formatTime(clock.duration) : "--:--"}</span>
          {Math.abs(clock.behind) >= 3 && scrub === null ? (
            <span className="hidden rounded bg-white/15 px-1.5 py-0.5 text-[11px] text-white/90 sm:inline" title="How far your player is from everyone else. It catches up on its own.">
              {clock.behind > 0 ? `${clock.behind} s behind` : `${-clock.behind} s ahead`}
            </span>
          ) : null}
          <span className="flex-1" />
          <Button variant="ghost" size="icon" className={touchButton} aria-label={muted ? "Unmute on this device" : "Mute on this device"} onClick={() => setMuted(value => !value)}>
            {muted || volume === 0 ? <VolumeX /> : <Volume2 />}
          </Button>
          {/* Phones and tablets set volume with their buttons; iOS ignores a page volume. */}
          <input type="range" aria-label="Volume on this device" className="hidden w-24 accent-white [@media(pointer:fine)]:block" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={event => { setMuted(false); setVolume(Number(event.target.value)); }} />
          <Button variant="ghost" size="icon" className={`${touchButton} hidden md:inline-flex`} aria-label={theater ? "Show the queue beside the video" : "Theater mode"} aria-pressed={theater} onClick={() => setTheater(!theater)}>
            {theater ? <Columns2 /> : <RectangleHorizontal />}
          </Button>
          {current && !isYouTube ? (
            <Button variant="ghost" size="icon" className={`${touchButton} hidden sm:inline-flex`} aria-label="Picture in picture" onClick={() => player.current?.pictureInPicture()}>
              <PictureInPicture2 />
            </Button>
          ) : null}
          {isFullscreen ? <Reactions onReact={say} compact /> : null}
          {isYouTube ? (
            <Button variant="ghost" size="icon" className={`${touchButton} ${captions ? "" : "opacity-60"}`} aria-label={captions ? "Turn subtitles off on this device" : "Turn subtitles on on this device"} aria-pressed={captions} onClick={() => setCaptions(!captions)}>
              <Captions />
            </Button>
          ) : null}
          {isFullscreen ? (
            <Button variant="ghost" size="icon" className={touchButton} aria-label={fullscreenChat ? "Hide chat" : "Show chat"} aria-pressed={fullscreenChat} onClick={() => setFullscreenChat(value => !value)}>
              <MessageSquare />
            </Button>
          ) : null}
          {currentVideoId ? (
            <Button variant="ghost" size="icon" className={touchButton} aria-label={comments ? "Hide YouTube comments" : "Show YouTube comments"} aria-pressed={Boolean(comments)} onClick={openComments}>
              <MessageSquareText />
            </Button>
          ) : null}
          {!call.joined ? (
            <Button variant="ghost" size="icon" className={`${touchButton} relative`} disabled={call.joining}
              aria-label={call.others.length ? `Join the video call (${call.others.length} in it)` : "Start a video call"} onClick={() => void call.join()}>
              <Video />
              {call.others.length ? <span className="absolute top-1 right-1 size-2 rounded-full bg-emerald-400" aria-hidden="true" /> : null}
            </Button>
          ) : null}
          <Button variant="ghost" size="icon" className={touchButton} aria-label={isFullscreen ? "Exit full screen" : "Full screen"} disabled={!current} onClick={fullscreen}>
            {isFullscreen ? <Minimize /> : <Maximize />}
          </Button>
        </div>
    </>
  );

  const playerSection = (
    <section aria-label="Player" className="min-w-0">
      <div
        ref={stage}
        tabIndex={-1}
        className={`outline-none ${windowFill ? "fixed inset-0 z-50 h-dvh" : "relative mx-auto"} w-full overflow-hidden bg-black ${isFullscreen && !controlsShown ? "cursor-none [&_*]:cursor-none" : ""} ${isFullscreen ? (windowFill ? "" : "h-full") : `aspect-video sm:rounded-lg ${theater ? "max-w-[calc((100dvh-12rem)*16/9)]" : ""}`}`}
        onPointerMove={event => {
          if (event.pointerType !== "mouse") return;
          // Some browsers send moves when the page changes under a resting mouse; only real movement counts.
          const last = lastPointer.current;
          if (Math.abs(event.clientX - last.x) + Math.abs(event.clientY - last.y) < 3) return;
          lastPointer.current = { x: event.clientX, y: event.clientY };
          showChrome();
        }}
      >
        {current ? (
          <>
            <Player key={`${current.id}:${reloadKey}`} ref={player} item={current} volume={playerVolume} captions={captions} onEnded={finish}
              onEvent={note}
              onProblem={kind => {
                if (kind) note(`problem reported: ${kind}`);
                if (kind === null) setProblem(null);
                else if (kind === "blocked") setJoined(false);
                else if (kind === "needs-tap") setEmbedTap(true);
                else setProblem({ itemId: current.id, kind });
              }} />
            {/* Blocks the embed's own controls, so nobody leaves sync by using them. */}
            <button
              type="button"
              data-stage-cover
              aria-label={joined ? playLabel : "Join playback"}
              className={`absolute inset-0 cursor-pointer touch-manipulation select-none [-webkit-touch-callout:none] ${embedTap && joined ? "pointer-events-none" : ""}`}
              onClick={stageClick}
              onPointerDown={startHold}
              onPointerUp={endHold}
              onPointerCancel={endHold}
              onPointerLeave={endHold}
              onContextMenu={event => event.preventDefault()}
            />
            <ChatOverlay messages={room.messages} offset={clockOffset.current} showText={!(isFullscreen && fullscreenChat)} raised={controlsShown && joined} />
            {flash ? (
              <div key={flash.key} className={`pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full bg-black/60 px-4 py-2 text-sm font-semibold text-white ${flash.side === "left" ? "left-[12%]" : flash.side === "right" ? "right-[12%]" : "left-1/2 -translate-x-1/2 top-6 translate-y-0"}`}>
                {flash.text}
              </div>
            ) : null}
            {embedTap && joined ? (
              <div className="pointer-events-none absolute inset-x-3 top-3 rounded-md bg-black/80 px-3 py-2 text-center text-xs text-white">
                Tap the video once to start it. This browser only lets YouTube start from a tap inside the player.
              </div>
            ) : null}
            {isFullscreen && fullscreenChat && !comments ? (
              <div className="absolute top-3 right-3 bottom-28 z-10 flex w-80 max-w-[45%]">
                <Chat messages={room.messages} name={name} offset={clockOffset.current} onSay={say} overlay />
              </div>
            ) : null}
            {joined && !embedTap ? (
              <div
                className={`transition-opacity duration-300 ${controlsShown ? "opacity-100" : "pointer-events-none opacity-0"}`}
                onFocusCapture={showChrome}
                onPointerDown={() => showChrome()}
              >
                <button
                  type="button"
                  aria-label={playLabel}
                  className="absolute top-1/2 left-1/2 flex size-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:bg-black/70 sm:size-20 [&_svg]:size-8 sm:[&_svg]:size-10"
                  onClick={() => { togglePlay(); showChrome(); }}
                >
                  {playback.playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" className="translate-x-0.5" />}
                </button>
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-2 pt-10 pb-1.5 text-white sm:px-4 sm:pb-3">
                  {controlsBar}
                </div>
              </div>
            ) : null}
            {problem?.itemId === current.id ? (
              <PlayerNotice
                title="This device can't play this video"
                detail="The file is probably encoded as AV1 or VP9, or its server refused the download. An H.264 .mp4 plays everywhere. Everyone else keeps watching."
              >
                <NoticeButton onClick={reloadVideo}><RefreshCw /> Try again</NoticeButton>
                <NoticeLink href={originalLink(current, clock.time)}><ExternalLink /> Open the file</NoticeLink>
                <NoticeButton onClick={skip}><SkipForward /> Skip for everyone</NoticeButton>
              </PlayerNotice>
            ) : stall && joined && !embedTap && !details ? (
              <PlayerNotice
                title={`Stuck loading for ${stall.seconds} s`}
                detail={`Your player is at ${formatTime(stall.at)}; everyone else is at ${formatTime(stall.roomAt)}. ${isYouTube ? "YouTube sometimes stalls after a jump or on a slow connection." : "The video's server may be slow or have stopped sending data."} Only you are affected.`}
              >
                <NoticeButton onClick={reloadVideo}><RefreshCw /> Reload video</NoticeButton>
                <NoticeButton onClick={catchUp}><SkipForward /> Jump to everyone</NoticeButton>
                <NoticeLink href={originalLink(current, stall.roomAt)}><ExternalLink /> {isYouTube ? "Open on YouTube" : "Open the file"}</NoticeLink>
                <NoticeButton onClick={() => setDetails(true)}><ActivityIcon /> Details</NoticeButton>
              </PlayerNotice>
            ) : null}
            {details ? (
              <PlaybackDetails
                player={player}
                item={current}
                roomTime={roomTime}
                offset={clockOffset.current}
                log={debugLog}
                counts={counts}
                viewers={room.viewers.length}
                roomPlaying={playback.playing}
                stuckFor={stall?.seconds ?? 0}
                onClose={() => setDetails(false)}
              />
            ) : null}
            {joined && startsIn > 0 ? (
              <div className="pointer-events-none absolute top-3 right-3 rounded-md bg-black/70 px-2.5 py-1 text-xs text-white">Buffering · starts in {startsIn}</div>
            ) : null}
            {!joined ? (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 p-4 text-center">
                <span className="rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground">Tap to join playback</span>
                <span className="text-xs text-white/70">{room.viewers.length > 1 ? `${room.viewers.length} people are watching` : "Your browser needs one tap before it plays sound"}</span>
              </div>
            ) : null}
          </>
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-1 p-6 text-center text-white/70">
            <p className="text-sm">Nothing is playing.</p>
            <p className="text-xs">Add a YouTube or video file link to start.</p>
          </div>
        )}
        {comments ? (
          <CommentsPanel token={token} videoId={comments.videoId} title={comments.title} fill={!current}
            autoOpen={endComments} onAutoOpen={setEndComments} onClose={closeComments}
            onWrite={joined && !composing ? () => setComposing(true) : undefined} />
        ) : null}
        {composing ? (
          <QuickSay name={name} onSay={say} onTyped={() => { typedAt.current = Date.now(); }}
            onDone={() => { setComposing(false); stage.current?.focus({ preventScroll: true }); }} />
        ) : null}
        <CallDock call={call} name={name} raised={controlsShown && joined && Boolean(current)} />
      </div>

      <div className={`mx-auto px-3 sm:px-0 ${theater ? "max-w-[calc((100dvh-12rem)*16/9)]" : ""}`}>
        {current ? (
          <div className="mt-3 min-w-0">
            <p className="truncate text-base font-semibold" title={current.title}>{current.title}</p>
            <p className="truncate text-xs text-muted-foreground">
              {current.addedBy ? `Added by ${current.addedBy}` : null}
              {current.addedBy && state.lastEvent ? " · " : null}
              {state.lastEvent ? <Activity event={state.lastEvent} offset={clockOffset.current} /> : null}
            </p>
          </div>
        ) : state.lastEvent ? <p className="mt-2 text-xs text-muted-foreground"><Activity event={state.lastEvent} offset={clockOffset.current} /></p> : null}
      </div>
    </section>
  );

  const queueSection = (
    <aside aria-label="Queue" className="min-w-0 self-start rounded-lg border p-3">
      <AddVideo onAdd={send} hasQueue={Boolean(current)} />
      {notice ? <p role="alert" className="mt-2 text-sm text-destructive">{notice}</p> : null}
      <div className="mt-4 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Up next <span className="font-normal text-muted-foreground">· {state.queue.length}</span></h2>
        {state.queue.length > 1 ? (
          <Button variant="ghost" size="xs" onClick={() => { if (window.confirm(`Remove all ${state.queue.length} videos from Up next?`)) void send({ type: "clear" }); }}>
            <X /> Clear
          </Button>
        ) : null}
      </div>
      {state.queue.length ? (
        <ol className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-1.5">
          {state.queue.map((item, index) => (
            <QueueRow key={item.id} item={item} position={index + 1} first={index === 0}
              onPlay={() => void send({ type: "playNow", itemId: item.id })}
              onUp={() => void send({ type: "moveUp", itemId: item.id })}
              onRemove={() => void send({ type: "remove", itemId: item.id })} />
          ))}
        </ol>
      ) : <p className="mt-2 text-sm text-muted-foreground">Nothing queued yet. Paste several links at once to fill the queue.</p>}
      {current ? (
        <Button variant="destructive-subtle" size="sm" className="mt-4" onClick={() => void send({ type: "remove", itemId: current.id })}>
          <Trash2 /> Remove current video
        </Button>
      ) : null}
      {state.history?.length ? (
        <PlayedList history={state.history} offset={clockOffset.current} onQueue={item => void send({ type: "add", url: item.url })} />
      ) : null}
    </aside>
  );

  return (
    <Shell wide={theater}>
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2 px-3 sm:px-0">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold sm:text-xl">Watch Together</h1>
          <p className="text-[0.8125rem] text-muted-foreground">{offline ? "Reconnecting…" : "Everyone with the link sees the same queue and video."}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ViewerList viewers={room.viewers} name={name} onRename={setName} />
          {call.joined ? (
            <Button variant="destructive-subtle" onClick={call.leave}><PhoneOff /> Leave call</Button>
          ) : (
            <Button variant="outline" disabled={call.joining} onClick={() => void call.join()}>
              <Video /> {call.joining ? "Starting…" : call.others.length ? `Join call · ${call.others.length}` : "Start a call"}
            </Button>
          )}
          <ShareLink />
        </div>
      </header>

      <div className={theater ? "grid gap-4" : "grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]"}>
        {playerSection}
        <div className={theater ? "mx-auto grid w-full max-w-6xl gap-4 px-3 sm:px-0 md:grid-cols-2" : "grid content-start gap-4 px-3 sm:px-0 lg:px-0"}>
          {queueSection}
          <Chat messages={room.messages} name={name} offset={clockOffset.current} onSay={say} />
        </div>
      </div>
      <p className="mt-6 hidden text-center text-xs text-muted-foreground [@media(pointer:fine)]:block">
        Shortcuts: Space play/pause · ← → 10 s · N next · F full screen · M mute · T theater · Enter write a message, even in full screen · C chat in full screen · D playback details · Double-click the sides to jump · Hold for 2×
      </p>
    </Shell>
  );
}

const PLAYED_HOW: Record<PlayedItem["how"], string> = { finished: "Finished", skipped: "Skipped", removed: "Removed", replaced: "Switched away" };

/** What the room watched before, newest first, so anyone can put a video back in the queue. */
function PlayedList({ history, offset, onQueue }: { history: PlayedItem[]; offset: number; onQueue(item: QueueItem): void }) {
  const now = Date.now() + offset;
  return (
    <details open className="group mt-4 border-t pt-3">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <span>Played <span className="font-normal text-muted-foreground">· {history.length}</span></span>
        <span className="text-xs font-normal text-muted-foreground group-open:hidden">Show</span>
        <span className="hidden text-xs font-normal text-muted-foreground group-open:inline">Hide</span>
      </summary>
      <ol className="mt-2 grid max-h-72 grid-cols-[minmax(0,1fr)] gap-1 overflow-y-auto">
        {history.map(entry => (
          <li key={`${entry.item.id}-${entry.at}`} className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted/60">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm" title={entry.item.title}>{entry.item.title}</p>
              <p className="truncate text-xs text-muted-foreground">
                {PLAYED_HOW[entry.how]} {shortAgo(now - entry.at) === "now" ? "just now" : `${shortAgo(now - entry.at)} ago`}
                {entry.item.addedBy ? ` · added by ${entry.item.addedBy}` : ""}
              </p>
            </div>
            <Button variant="ghost" size="xs" aria-label={`Queue ${entry.item.title} again`} title="Queue again" onClick={() => onQueue(entry.item)}>
              <ListPlus /> Again
            </Button>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** The chat panel. `overlay` draws it see-through over the fullscreen video. */
function Chat({ messages, name, offset, onSay, overlay = false }: { messages: ChatMessage[]; name: string; offset: number; onSay(text: string): Promise<boolean>; overlay?: boolean }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  const lastId = messages.at(-1)?.id;
  const visible = messages.filter(message => !isReaction(message.text));
  useEffect(() => {
    const element = list.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [lastId]);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const message = text.trim();
    if (!message || sending) return;
    setSending(true);
    pinned.current = true;
    if (await onSay(message)) setText("");
    setSending(false);
  };
  const now = Date.now() + offset;
  return (
    <section aria-label="Chat" className={overlay
      ? "flex min-h-0 w-full flex-col rounded-lg border border-white/10 bg-black/55 p-3 text-white backdrop-blur-sm"
      : "flex min-w-0 flex-col self-start rounded-lg border p-3"}>
      <h2 className="text-sm font-semibold">Chat</h2>
      <ol
        ref={list}
        aria-live="polite"
        className={`mt-2 grid content-start gap-1.5 overflow-y-auto text-sm ${overlay ? "min-h-0 flex-1" : "max-h-80 min-h-24"}`}
        onScroll={event => { const element = event.currentTarget; pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40; }}
      >
        {visible.length ? visible.map(message => (
          <li key={message.id} className="min-w-0 break-words">
            <span className={`font-semibold ${message.name === name && !overlay ? "text-primary" : ""}`}>{message.name}</span>{" "}
            <span className={`text-xs ${overlay ? "text-white/60" : "text-muted-foreground"}`} title={new Date(message.at).toLocaleString()}>{shortAgo(now - message.at)}</span>
            <p className="whitespace-pre-wrap">{message.text}</p>
          </li>
        )) : <li className={overlay ? "text-white/60" : "text-muted-foreground"}>No messages yet. Say hi.</li>}
      </ol>
      <form className="mt-2 flex gap-2" onSubmit={submit}>
        <Input aria-label="Message" value={text} maxLength={500} onChange={event => setText(event.target.value)} placeholder={`Message as ${name}`} autoComplete="off" enterKeyHint="send" className="h-10 sm:h-9" />
        <Button type="submit" size="icon" className="size-10 shrink-0 sm:size-9" aria-label="Send message" disabled={sending || !text.trim()}><Send /></Button>
      </form>
      <Reactions onReact={onSay} />
    </section>
  );
}

/** One-tap reactions. Each floats over everyone's video. */
function Reactions({ onReact, compact = false }: { onReact(text: string): Promise<boolean>; compact?: boolean }) {
  return (
    <div className={compact ? "hidden items-center lg:flex" : "mt-2 flex flex-wrap gap-1"} role="group" aria-label="React">
      {REACTIONS.map(emoji => (
        <button key={emoji} type="button" aria-label={`React with ${emoji}`}
          className={`rounded-md leading-none transition hover:scale-110 hover:bg-white/10 active:scale-95 ${compact ? "px-1 py-1 text-lg" : "px-2 py-1.5 text-xl"}`}
          onClick={() => void onReact(emoji)}>
          {emoji}
        </button>
      ))}
    </div>
  );
}

/**
 * New chat lines fade in over the video and disappear after a few seconds, as on Twitch.
 * Reactions float up the right side. Only messages that arrive while the page is open show.
 */
function ChatOverlay({ messages, offset, showText, raised }: { messages: ChatMessage[]; offset: number; showText: boolean; raised: boolean }) {
  const [seenUpTo] = useState(() => messages.at(-1)?.id ?? 0);
  const [now, setNow] = useState(() => Date.now());
  /** When each message reached this page, so a late joiner never sees old ones flash by. */
  const [arrived, setArrived] = useState<ReadonlyMap<number, number>>(() => new Map());
  const lastId = messages.at(-1)?.id;
  useEffect(() => {
    const at = Date.now();
    setNow(at);
    setArrived(previous => {
      // Timed from arrival, not from sending: a message that took a few seconds to get here still shows
      // in full. Only a real backlog, say after a long reconnect, stays in the chat list.
      const fresh = messages.filter(message => message.id > seenUpTo && !previous.has(message.id) && at + offset - message.at < CHAT_BACKLOG_MS);
      if (!fresh.length) return previous;
      const next = new Map([...previous].filter(([, time]) => at - time < CHAT_OVERLAY_MS));
      for (const message of fresh) next.set(message.id, at);
      return next;
    });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
    // Messages change identity on every poll; the newest id says when there is something new.
  }, [lastId, seenUpTo]);
  const fresh = messages.filter(message => {
    const at = arrived.get(message.id);
    return at !== undefined && now - at < CHAT_OVERLAY_MS;
  });
  // The newest few, newest at the bottom; the chat list keeps the rest.
  const lines = fresh.filter(message => !isReaction(message.text)).slice(-CHAT_OVERLAY_LINES);
  const reactions = fresh.filter(message => isReaction(message.text)).slice(-12);
  return (
    <>
      {showText && lines.length ? (
        <ol aria-hidden="true" className={`pointer-events-none absolute left-3 grid max-w-[min(26rem,60%)] gap-1 transition-[bottom] duration-300 ${raised ? "bottom-24 sm:bottom-28" : "bottom-3"}`}>
          {lines.map((message, index) => (
            // Older lines step back as new ones arrive below them.
            <li key={message.id} className="w-fit max-w-full transition-opacity duration-500" style={{ opacity: [1, 0.75, 0.5, 0.3][lines.length - 1 - index] }}>
              <div className="watch-chat-line rounded-lg bg-black/60 px-2.5 py-1 text-sm leading-snug text-white shadow backdrop-blur-sm">
                <span className="mr-1.5 font-bold" style={{ color: nameColor(message.name) }}>{message.name}</span>
                <span className="break-words">{message.text}</span>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {reactions.map(message => (
        <span key={message.id} aria-hidden="true"
          className="watch-reaction pointer-events-none absolute animate-[watch-reaction-float_2.8s_ease-out_forwards] text-4xl drop-shadow"
          style={reactionSpot(message.id)}>
          {message.text}
          <span className="block text-center text-[0.625rem] font-semibold text-white">{message.name}</span>
        </span>
      ))}
    </>
  );
}

/** A steady, readable colour per name, as stream chats do. */
function nameColor(name: string) {
  const hue = [...name].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 11);
  return `hsl(${hue} 85% 72%)`;
}

/**
 * A scattered spot for a reaction, anywhere over the picture. It comes from the message id, so the
 * spot stays put while the reaction floats.
 */
function reactionSpot(id: number): React.CSSProperties {
  const random = (salt: number) => { const value = Math.sin(id * 12.9898 + salt * 78.233) * 43758.5453; return value - Math.floor(value); };
  // Kept above the bottom third, where the chat lines and the controls sit.
  return { left: `${6 + random(1) * 80}%`, top: `${16 + random(2) * 44}%` };
}

function shortAgo(ms: number) {
  const seconds = Math.max(0, ms / 1000);
  return seconds < 60 ? "now" : seconds < 3600 ? `${Math.floor(seconds / 60)} min` : seconds < 86_400 ? `${Math.floor(seconds / 3600)} h` : `${Math.floor(seconds / 86_400)} d`;
}

function Activity({ event, offset }: { event: RoomEvent; offset: number }) {
  const [, rerender] = useState(0);
  useEffect(() => { const timer = setInterval(() => rerender(value => value + 1), 15_000); return () => clearInterval(timer); }, []);
  const seconds = Math.max(0, (Date.now() + offset - event.at) / 1000);
  const ago = seconds < 10 ? "just now" : seconds < 60 ? `${Math.floor(seconds)} s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)} min ago` : `${Math.floor(seconds / 3600)} h ago`;
  return <span>{event.by ? `${event.by} ${event.text}` : event.text} · {ago}</span>;
}

function ViewerList({ viewers, name, onRename }: { viewers: Viewer[]; name: string; onRename(name: string): void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(name);
  const count = Math.max(viewers.length, 1);
  return (
    <div className="relative">
      <Button variant="outline" aria-expanded={open} onClick={() => { setDraft(name); setOpen(value => !value); }}>
        <Users /> {count} watching
      </Button>
      {open ? (
        <div className="absolute right-0 z-20 mt-2 w-64 rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg">
          <form onSubmit={event => { event.preventDefault(); onRename(draft); setOpen(false); }}>
            <label htmlFor="watch-name" className="text-xs font-medium text-muted-foreground">Your name</label>
            <div className="mt-1 flex gap-1.5">
              <Input id="watch-name" value={draft} maxLength={32} onChange={event => setDraft(event.target.value)} autoComplete="nickname" />
              <Button type="submit" size="icon" aria-label="Save name" disabled={!draft.trim()}><Pencil /></Button>
            </div>
          </form>
          <ul className="mt-3 grid gap-1 text-sm">
            {viewers.length ? viewers.map(viewer => (
              <li key={viewer.id} className="flex items-center gap-2 truncate">
                <span className="size-2 shrink-0 rounded-full bg-positive" aria-hidden="true" />
                <span className="truncate">{viewer.name}</span>
                {viewer.call ? (
                  <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground [&_svg]:size-3.5" title="In the video call">
                    {viewer.call.video ? <Video aria-label="Camera on" /> : <VideoOff aria-label="Camera off" />}
                    {viewer.call.audio ? null : <MicOff aria-label="Muted" />}
                  </span>
                ) : null}
              </li>
            )) : <li className="text-muted-foreground">Connecting…</li>}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function AddVideo({ onAdd, hasQueue }: { onAdd(action: { type: "add"; url: string; playNext?: boolean }): Promise<boolean>; hasQueue: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async (playNext: boolean) => {
    const links = splitLinks(text);
    if (!links.length || busy) return;
    setBusy(true);
    // Queued-next links go in reverse, so they still play in the pasted order.
    const ordered = playNext ? [...links].reverse() : links;
    const failed: string[] = [];
    for (const url of ordered) if (!await onAdd({ type: "add", url, ...(playNext ? { playNext } : {}) })) failed.push(url);
    setText(failed.join("\n"));
    setBusy(false);
  };
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void add(false); };
  return (
    <form onSubmit={submit}>
      <label htmlFor="watch-link" className="text-sm font-semibold">Add videos</label>
      <div className="mt-1.5 flex gap-2">
        <Input id="watch-link" value={text} onChange={event => setText(event.target.value)} placeholder="YouTube or video file links" autoComplete="off" spellCheck={false} enterKeyHint="go" className="h-10 sm:h-9" />
        <Button type="submit" className="h-10 sm:h-9" disabled={busy || !text.trim()}>{busy ? "Adding…" : "Add"}</Button>
      </div>
      {hasQueue ? (
        <Button type="button" variant="ghost" size="sm" className="mt-1.5" disabled={busy || !text.trim()} onClick={() => void add(true)}>
          <ListPlus /> Play next instead
        </Button>
      ) : null}
    </form>
  );
}

function QueueRow({ item, position, first, onPlay, onUp, onRemove }: { item: QueueItem; position: number; first: boolean; onPlay(): void; onUp(): void; onRemove(): void }) {
  return (
    <li className="flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5">
      <span className="w-4 shrink-0 text-center text-xs tabular-nums text-muted-foreground">{position}</span>
      {item.source.kind === "youtube"
        ? <img src={`https://i.ytimg.com/vi/${item.source.videoId}/mqdefault.jpg`} alt="" className="h-9 w-16 shrink-0 rounded object-cover" loading="lazy" />
        : <span className="flex h-9 w-16 shrink-0 items-center justify-center rounded bg-muted text-[0.625rem] text-muted-foreground">VIDEO</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm" title={item.title}>{item.title}</span>
        {item.addedBy ? <span className="block truncate text-xs text-muted-foreground">{item.addedBy}</span> : null}
      </span>
      <span className="flex shrink-0">
        <Button variant="ghost" size="icon-sm" className="size-10 sm:size-8" aria-label={`Play ${item.title} now`} onClick={onPlay}><Play /></Button>
        <Button variant="ghost" size="icon-sm" className="size-10 sm:size-8" aria-label={`Move ${item.title} up`} disabled={first} onClick={onUp}><ArrowUp /></Button>
        <Button variant="ghost" size="icon-sm" className="size-10 sm:size-8" aria-label={`Remove ${item.title}`} onClick={onRemove}><Trash2 /></Button>
      </span>
    </li>
  );
}

function ShareLink() {
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function" && window.matchMedia?.("(pointer: coarse)").matches;
  const copy = () => {
    void navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  if (canShare) {
    return <Button variant="outline" onClick={() => void navigator.share({ title: "Watch Together", url: window.location.href }).catch(() => {})}><Share2 /> Invite</Button>;
  }
  return <Button variant="outline" onClick={copy}>{copied ? <Check /> : <Link2 />} {copied ? "Link copied" : "Copy room link"}</Button>;
}

/** Subtitles start off and the choice stays on this device. YouTube otherwise decides on its own. */
function useCaptions() {
  const [captions, setState] = useState(() => {
    try { return window.localStorage.getItem(CAPTIONS_KEY) === "on"; } catch { return false; }
  });
  const set = useCallback((value: boolean) => {
    try { window.localStorage.setItem(CAPTIONS_KEY, value ? "on" : "off"); } catch { /* private mode */ }
    setState(value);
  }, []);
  return [captions, set] as const;
}

function useTheater() {
  const [theater, setState] = useState(() => {
    try { return window.localStorage.getItem(LAYOUT_KEY) !== "side"; } catch { return true; }
  });
  const set = useCallback((value: boolean) => {
    try { window.localStorage.setItem(LAYOUT_KEY, value ? "theater" : "side"); } catch { /* private mode */ }
    setState(value);
  }, []);
  return [theater, set] as const;
}

/** Whether focus is in a text field inside `container`. */
export function isTypingIn(container: Element | null) {
  const active = document.activeElement;
  return Boolean(container && active && container.contains(active) && active.matches("input:not([type=range]):not([type=checkbox]), textarea, [contenteditable='true']"));
}

/**
 * A one-line message bar inside the player. Enter sends and returns to the video, Escape returns
 * without sending. It lives inside the full-screen element, so writing with a keyboard (an iPad with
 * a keyboard attached, a laptop) never leaves full screen.
 */
function QuickSay({ name, onSay, onTyped, onDone }: { name: string; onSay(text: string): Promise<boolean>; onTyped(): void; onDone(): void }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus({ preventScroll: true }); }, []);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const message = text.trim();
    if (!message) { onDone(); return; }
    if (sending) return;
    setSending(true);
    const sent = await onSay(message);
    setSending(false);
    if (sent) onDone();
  };
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  return (
    <form
      aria-label="Write a message"
      className="absolute bottom-24 left-3 z-40 flex w-[min(28rem,calc(100%-1.5rem))] items-center gap-2 rounded-full bg-black/75 py-1.5 pr-1.5 pl-4 text-white shadow-2xl ring-1 ring-white/20 backdrop-blur-md sm:bottom-28"
      onSubmit={submit} onClick={stop} onPointerDown={stop} onDoubleClick={stop}
    >
      <input
        ref={field}
        aria-label="Message"
        value={text}
        maxLength={500}
        placeholder={`Message as ${name} · Enter sends · Esc back`}
        autoComplete="off"
        enterKeyHint="send"
        className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-white/50"
        onChange={event => { setText(event.target.value); onTyped(); }}
        onKeyDown={event => {
          onTyped();
          // Escape only closes the bar; full screen and open panels stay as they are.
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onDone(); }
        }}
        onBlur={() => { if (!text.trim() && !sending) onDone(); }}
      />
      <button type="submit" aria-label="Send message" disabled={sending || !text.trim()}
        className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white text-black transition disabled:opacity-40">
        <Send className="size-4" />
      </button>
    </form>
  );
}

/** Keyboard shortcuts that stay out of the way while typing. */
function useShortcuts(bindings: Record<string, () => void>) {
  const latest = useRef(bindings);
  useEffect(() => { latest.current = bindings; });
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      // Panels that scroll keep the scrolling keys for themselves.
      if (target?.closest("[data-own-keys]") && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) return;
      // Space and Enter on a focused button or link press it, as usual.
      // The invisible button over the video is the exception for Enter: it opens the message bar.
      if (event.key === " " && target?.closest("button, a, [role='button']")) return;
      if (event.key === "Enter" && target?.closest("button, a, [role='button']") && !target.closest("[data-stage-cover]")) return;
      const action = latest.current[event.key.length === 1 ? event.key.toLowerCase() : event.key];
      if (!action) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);
}

function Shell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <main className={`mx-auto min-h-dvh w-full bg-background pt-3 pb-8 text-foreground sm:p-6 ${wide ? "max-w-[1800px]" : "max-w-7xl"}`}>{children}</main>;
}

/** An explanation over the player with fixes the viewer can try themselves. */
function PlayerNotice(props: { title: string; detail: string; children: ReactNode }) {
  return (
    <div role="status" className="absolute inset-x-3 top-3 z-20 mx-auto max-w-md rounded-lg bg-black/85 p-3 text-white shadow-lg backdrop-blur-sm">
      <p className="text-sm font-medium">{props.title}</p>
      <p className="mt-0.5 text-xs text-white/75">{props.detail}</p>
      <div className="mt-2.5 flex flex-wrap gap-1.5">{props.children}</div>
    </div>
  );
}

const noticeAction = "inline-flex h-8 items-center gap-1.5 rounded-md bg-white/15 px-2.5 text-xs font-medium text-white transition hover:bg-white/25 [&_svg]:size-3.5";

function NoticeButton(props: { onClick(): void; children: ReactNode }) {
  return <button type="button" className={noticeAction} onClick={props.onClick}>{props.children}</button>;
}

function NoticeLink(props: { href: string; children: ReactNode }) {
  return <a className={noticeAction} href={props.href} target="_blank" rel="noreferrer">{props.children}</a>;
}

type DetailsProps = {
  player: React.RefObject<PlayerHandle | null>;
  item: QueueItem;
  roomTime(): number;
  offset: number;
  log: React.RefObject<{ at: number; text: string }[]>;
  counts: React.RefObject<{ jumps: number; waits: number; stalls: number }>;
  viewers: number;
  roomPlaying: boolean;
  stuckFor: number;
  onClose(): void;
};

type Connection = { effectiveType?: string; downlink?: number; rtt?: number; saveData?: boolean };

/**
 * Live numbers about this viewer's playback and a log of what happened, so a viewer can see why it
 * buffers (a slow download, the room jumping, a stalled server) and copy a report to share.
 */
function PlaybackDetails(props: DetailsProps) {
  const [, setTick] = useState(0);
  const [copied, setCopied] = useState(false);
  const download = useRef<{ end: number; at: number; pace?: number }>({ end: -1, at: 0 });
  useEffect(() => {
    const timer = setInterval(() => setTick(value => value + 1), 500);
    return () => clearInterval(timer);
  }, []);

  const handle = props.player.current;
  const stats = handle?.stats();
  const time = handle?.time();
  const roomAt = props.roomTime();
  const gap = time === undefined ? undefined : roomAt - time;
  // Download pace: how many seconds of video arrive per second. Below 1× the video cannot keep up.
  const now = Date.now();
  const end = stats?.bufferedEnd;
  if (end !== undefined && now - download.current.at >= 2000) {
    const previous = download.current;
    const pace = previous.at && end >= previous.end ? (end - previous.end) / ((now - previous.at) / 1000) : undefined;
    download.current = { end, at: now, ...(pace !== undefined ? { pace } : {}) };
  }
  const pace = download.current.pace;
  const connection = (navigator as Navigator & { connection?: Connection }).connection;
  const host = props.item.source.kind === "youtube" ? `YouTube ${props.item.source.videoId}` : safeHost(props.item.source.url);
  const ahead = stats?.bufferedAhead;
  const verdict =
    stats === undefined ? "No player yet."
      : props.stuckFor > 0 && ahead !== undefined && ahead >= 3 ? `Stuck for ${props.stuckFor} s although ${ahead.toFixed(0)} s is downloaded, so the player itself hangs. Reload video usually fixes it.`
      : props.stuckFor > 0 ? `Stuck for ${props.stuckFor} s waiting for the download. The connection or the video's server is too slow right now.`
      : props.roomPlaying && stats.state.startsWith("paused") ? "The room is playing but this player is stopped; it is being restarted."
      : ahead !== undefined && ahead < 3 && pace !== undefined && pace < 1 ? "The download is slower than the video. Expect pauses until it catches up; a lower-quality file helps."
      : ahead !== undefined && ahead < 3 ? "Very little video downloaded ahead. Short pauses are likely."
      : gap !== undefined && Math.abs(gap) > 3 ? `You are ${Math.abs(gap).toFixed(1)} s ${gap > 0 ? "behind" : "ahead of"} the room; it catches up on its own.`
      : "Playback looks healthy.";

  const rows: [string, string][] = [
    ["Video", host],
    ["Player", stats?.state ?? "—"],
    ["Position", time === undefined ? "—" : `you ${formatTime(time)} · room ${formatTime(roomAt)} · gap ${gap === undefined ? "—" : `${gap >= 0 ? "+" : ""}${gap.toFixed(1)} s`}`],
    ["Downloaded ahead", ahead === undefined ? "unknown" : `${ahead.toFixed(1)} s`],
    ["Download pace", pace === undefined ? "measuring…" : `${pace.toFixed(1)}× real time${pace === 0 && ahead !== undefined && ahead > 20 ? " (buffer full, browser resting)" : ""}`],
    ["Picture", `${stats?.resolution ?? "—"}${stats?.droppedFrames ? ` · dropped ${stats.droppedFrames}` : ""}`],
    ["Speed", `${stats?.rate ?? 1}×`],
    ["Network", connection ? `${connection.effectiveType ?? "?"}${connection.downlink !== undefined ? ` · ~${connection.downlink} Mbit/s` : ""}${connection.rtt !== undefined ? ` · ${connection.rtt} ms` : ""}${connection.saveData ? " · data saver" : ""}` : "not reported by this browser"],
    ["Since opening", `${props.counts.current.waits} waits · ${props.counts.current.jumps} sync jumps · ${props.counts.current.stalls} stuck`],
    ["Clock offset", `${Math.round(props.offset)} ms · ${props.viewers} watching`],
  ];
  const entries = props.log.current.slice(-40).reverse();

  const copy = () => {
    const report = {
      at: new Date().toISOString(),
      userAgent: navigator.userAgent,
      video: host,
      verdict,
      ...Object.fromEntries(rows),
      log: props.log.current.map(entry => `${new Date(entry.at).toISOString().slice(11, 23)} ${entry.text}`),
    };
    void navigator.clipboard?.writeText(JSON.stringify(report, null, 2)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="absolute top-3 left-3 z-30 flex max-h-[calc(100%-1.5rem)] w-[min(26rem,calc(100%-1.5rem))] flex-col rounded-lg bg-black/85 text-white shadow-lg backdrop-blur-sm" role="dialog" aria-label="Playback details">
      <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
        <p className="flex-1 text-sm font-medium">Playback details</p>
        <button type="button" className={noticeAction} onClick={copy}>{copied ? <Check /> : null}{copied ? "Copied" : "Copy report"}</button>
        <button type="button" aria-label="Close playback details" className="rounded p-1 text-white/70 hover:bg-white/15 hover:text-white [&_svg]:size-4" onClick={props.onClose}><X /></button>
      </div>
      <div className="min-h-0 overflow-y-auto px-3 py-2 font-mono text-[11px] leading-relaxed">
        <p className="mb-1.5 font-sans text-xs text-white/90">{verdict}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-white/55">{label}</dt>
              <dd className="break-all">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 mb-1 font-sans text-xs text-white/55">What happened (newest first)</p>
        <ol className="space-y-0.5">
          {entries.length ? entries.map(entry => (
            <li key={`${entry.at}-${entry.text}`} className="flex gap-2">
              <span className="shrink-0 text-white/45 tabular-nums">{Math.max(0, Math.round((now - entry.at) / 1000))} s</span>
              <span className="text-white/85">{entry.text}</span>
            </li>
          )) : <li className="text-white/55">Nothing yet.</li>}
        </ol>
      </div>
    </div>
  );
}

function safeHost(url: string): string {
  try { return new URL(url).host; } catch { return "file"; }
}
