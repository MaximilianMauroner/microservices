import { JellyfinQuality } from "./JellyfinQuality.js";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type * as React from "react";
import { Dices, Shuffle, Loader2, Activity as ActivityIcon, ArrowUp, ClipboardPaste, CornerDownRight, ExternalLink, GripVertical, Reply, RotateCcw, ThumbsUp, WifiOff, RefreshCw, Check, Columns2, Link2, ListPlus, Captions, PictureInPicture2, X, Maximize, MessageSquare, Minimize, Pause, Pencil, Play, RectangleHorizontal, Send, Share2, SkipForward, Trash2, Users, Video, VideoOff, MessageSquareText, MicOff, PhoneOff, Volume2, VolumeX } from "lucide-react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Input } from "../../platform/ui/components/ui/input.js";
import { displayTitle, formatTime, originalLink, parseVideoLink, positionAt, splitLinks, youtubeIdOf, type PlayedItem, type QueueItem, type RoomAction, type RoomEvent } from "./domain.js";
import { buzz, lastRoom, linksInAddress, useFileFacts, useLastRoom, usePasteAndDrop, useRotateToFill, useSeenMessages, useWakeLock, videoLinksIn } from "./comforts.js";
import { toast } from "../../platform/ui/components/ui/toast.js";
import { randomName, roomRequest, useLocalVolume, usePresence, useRoom, useViewerName, type ChatMessage, type Viewer } from "./client.js";
import { isOwnUpload, Player, type PlayerHandle, type PlayerProblem } from "./players.js";
import { useCall } from "./call.js";
import { CallDock } from "./CallDock.js";
import { canSetMediaVolume, duckFactor, unlockAudio, useDuck, useSmooth } from "./audio.js";
import { CommentsPanel, useEndComments } from "./CommentsPanel.js";
import { JellyfinPanel, type QueueEntry } from "./JellyfinPanel.js";
import { itemSeconds, itemTitle, libraryItem, posterUrl, readSession } from "./jellyfin.js";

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
const AUTO_RELOAD_AFTER_S = 12;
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
const IDLE_CLOCK = { itemId: null, time: 0, duration: 0, behind: 0 } as const;
/** Messages older than this when they arrive (a backlog after reconnecting) stay in the chat list only. */
const CHAT_BACKLOG_MS = 60_000;
const WAIT_KEY = "watch-together:wait-for-me";
/** How long this viewer's video may buffer mid-playback before the room waits for it. */
const WAIT_AFTER_MS = 2500;
/** Waiting is for the odd hiccup. On a connection that keeps failing, the room plays on after this many. */
const MAX_WAITS = 3;
const WAIT_WINDOW_MS = 5 * 60_000;
/** A wait whose viewer vanished, or that never ends, is ended by anyone after this long. */
const WAIT_LIMIT_MS = 30_000;
const TYPING_IDLE_MS = 4000;
/** A buffering viewer holds the room only once they fall this far behind; short hiccups catch up by themselves. */
const WAIT_BEHIND_SECONDS = 5;
/** Further behind than this, a viewer never holds the room: waiting would rewind everyone that far. */
const WAIT_MAX_BEHIND_SECONDS = 20;
/** Up next shows this many until someone asks for the rest. */
const QUEUE_PREVIEW = 5;

/** Opening /watch makes a new room and moves into it. */
export function NewRoomPage() {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const started = useRef(-1);
  useEffect(() => {
    if (started.current === attempt) return;
    started.current = attempt;
    // Links shared to the app, and the home screen app itself, go back to the last room while it exists.
    const links = linksInAddress(window.location.search);
    const adding = links.length ? `?${links.map(link => `add=${encodeURIComponent(link)}`).join("&")}` : "";
    const resume = links.length > 0 || new URLSearchParams(window.location.search).has("resume");
    const last = resume ? lastRoom() : null;
    const existing = last ? roomRequest(`/${last}`).then(room => room.token, () => null) : Promise.resolve(null);
    void existing.then(token => token ?? roomRequest("", { method: "POST", body: "{}" }).then(room => room.token))
      .then(token => window.location.replace(`/watch/r/${token}${adding}`))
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
  const [name, setName, nameChosen] = useViewerName();
  const [namePrompt, setNamePrompt] = useState(!nameChosen);
  const { room, gone, offline, notice, send, say, clockOffset } = useRoom(token, name);
  const [sessionId] = useState(() => crypto.randomUUID());
  const call = useCall(token, sessionId, room?.viewers ?? []);
  /** Shown to the others: "Ben is typing…", "Ben is buffering…". */
  const [typing, setTyping] = useState(false);
  const [buffering, setBuffering] = useState(false);
  usePresence(token, name, sessionId, call.state, { buffering, typing });
  useLastRoom(token);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const markTyping = useCallback((active: boolean) => {
    clearTimeout(typingTimer.current);
    setTyping(active);
    if (active) typingTimer.current = setTimeout(() => setTyping(false), TYPING_IDLE_MS);
  }, []);
  const [waitForMe, setWaitForMe] = useWaitForMe();
  const bufferingSince = useRef(0);
  const waitsSent = useRef<number[]>([]);
  /** The video this player has really played. Loading its first seconds is not falling behind, so it never holds the room. */
  const startedItem = useRef<string | null>(null);
  const waitStarted = useRef(0);
  const resumeSent = useRef(false);
  /** Seconds left before the room starts, and how many it counted from. */
  const leadFrom = useRef(0);
  /** How dark this viewer made the picture with a swipe, from 0 to 0.8. */
  const [dim, setDim] = useState(0);
  const swipe = useRef<{ x: number; y: number; side: "dim" | "volume"; start: number; active: boolean } | null>(null);
  const player = useRef<PlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [joined, setJoined] = useState(false);
  /**
   * Set when the device itself paused: headphones unplugged, a phone call, the lock screen button.
   * Only this viewer stops; the room plays on, and "Catch up" brings them back to everyone.
   */
  const [held, setHeld] = useState(false);
  const [volume, setVolume] = useLocalVolume();
  const [muted, setMuted] = useState(false);
  // The movie gets quieter while people in the call talk, so voices carry over it, and comes back up
  // smoothly once they stop. Who counts and how much quieter is each device's own choice.
  const [duck, setDuck] = useDuck();
  const othersTalking = call.peers.some(peer => call.speaking.has(peer.id));
  const duckBy = useSmooth(call.joined ? duckFactor(duck, othersTalking, call.speaking.has("me")) : 1);
  const playerVolume = muted ? 0 : volume * duckBy;
  const [theater, setTheater] = useTheater();
  /** Where this viewer's player is, and which queue item that reading belongs to. */
  const [clock, setClock] = useState<{ itemId: string | null; time: number; duration: number; behind: number }>({ itemId: null, time: 0, duration: 0, behind: 0 });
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
  /** Near the end of a video a small "Comments" chip offers them, instead of a panel over the picture. */
  const [commentsOffer, setCommentsOffer] = useState<string | null>(null);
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
  const [problem, setProblem] = useState<{ itemId: string; kind: PlayerProblem; detail?: string } | null>(null);
  const [jellyfinOpen, setJellyfinOpen] = useState(false);
  /** The embed needs a tap inside itself, so the layer that normally covers it steps aside. */
  const [embedTap, setEmbedTap] = useState(false);
  /** Whether a video already played on this page: then only iPhone and iPad can still need a tap. */
  const everPlayed = useRef(false);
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
  // On a phone the 16:9 player is too short to read comments over, so they move below it.
  const phoneWidth = usePhoneWidth();
  const [chrome, setChrome] = useState(true);
  const [flash, setFlash] = useState<{ text: string; side: "left" | "right" | "center"; key: number } | null>(null);
  const chromeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tap = useRef<{ at: number; zone: "left" | "middle" | "right"; seeking: boolean; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const hold = useRef<{ timer?: ReturnType<typeof setTimeout>; active: boolean; suppressClick: boolean }>({ active: false, suppressClick: false });
  const endedFor = useRef<string | null>(null);
  const lastSeek = useRef(0);

  const state = room?.state;
  const current = state?.nowPlaying ?? null;
  // Below the video on phones, and whenever a call is on, so the comments never cover the callers.
  const callOnly = call.joined && !current;
  const commentsBelow = !isFullscreen && (call.joined || (phoneWidth && Boolean(current)));
  // Right after the video changes, the clock still holds the last video's reading until the next tick.
  const liveClock = clock.itemId === current?.id ? clock : IDLE_CLOCK;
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
    let lastTick = Date.now();
    const sync = () => {
      const handle = player.current;
      if (!handle) return;
      // After the device slept, or the tab was frozen, no progress was possible: the stall timer starts over.
      if (Date.now() - lastTick > 2000) progress.current = { time: -1, at: 0 };
      lastTick = Date.now();
      const expected = roomTime();
      if (!joined) { setStall(null); setBuffering(false); }
      const duration = handle.duration() ?? 0;
      const serverNow = Date.now() + clockOffset.current;
      // During the lead-in every player waits at the start position and fills its buffer.
      const leadIn = playback.playing && serverNow < playback.updatedAt;
      if (joined && held) {
        if (handle.isPlaying()) handle.pause();
        setStall(null);
        setBuffering(false);
      } else if (joined) {
        const actual = handle.time();
        if (leadIn || !playback.playing) {
          progress.current = { time: -1, at: 0 };
          bufferingSince.current = 0;
          setStall(null);
          if (!playback.playing && playback.waitingFor === name) {
            // The room waits for this viewer: once enough video is in hand, it goes on for everyone.
            if (!waitStarted.current) waitStarted.current = Date.now();
            const waited = Date.now() - waitStarted.current;
            const ahead = handle.stats().bufferedAhead;
            // A player that never settles (YouTube on iPad can spin while paused) still lets the room go on.
            const ready = waited > WAIT_LIMIT_MS || (!handle.buffering() && waited > 1500 && (ahead === undefined ? waited > 4000 : ahead >= 6 || waited > 20_000));
            setBuffering(!ready);
            if (ready && !resumeSent.current) {
              resumeSent.current = true;
              // Waiting didn't help this player, so it stops holding everyone up for a while.
              if (waited > WAIT_LIMIT_MS) waitsSent.current = Array.from({ length: MAX_WAITS }, () => Date.now());
              note(`wait: caught up after ${(waited / 1000).toFixed(1)} s${ahead !== undefined ? ` with ${ahead.toFixed(1)} s downloaded ahead` : ""}, resuming the room`);
              void send({ type: "resume", position: playback.position, itemId: current.id });
            }
          } else {
            waitStarted.current = 0;
            resumeSent.current = false;
            setBuffering(false);
          }
          // The player the room waits for keeps loading: pausing YouTube mid-load can hang it for good on iPad.
          const loadingForRoom = !playback.playing && playback.waitingFor === name && handle.buffering();
          if (handle.isPlaying() && !loadingForRoom) handle.pause();
          // The speed is left alone while paused: YouTube reloads on every speed change.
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
          } else {
            everPlayed.current = true;
            if (!handle.buffering()) startedItem.current = current.id;
            if (embedTap) setEmbedTap(false);
          }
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
          // Buffering in the middle of playback: tell the others, and after a moment let the room wait.
          if (handle.buffering()) { if (!bufferingSince.current) bufferingSince.current = now; } else bufferingSince.current = 0;
          const bufferingFor = bufferingSince.current ? now - bufferingSince.current : 0;
          setBuffering(bufferingFor > 1200);
          waitsSent.current = waitsSent.current.filter(at => now - at < WAIT_WINDOW_MS);
          // A background tab is throttled and can't tell real buffering apart, so it never holds the room.
          // Far behind is a player still finding its place (a stream that is being converted starts slowly),
          // not a hiccup: it jumps to the others instead of pulling the whole room back to itself.
          const behind = expected - (actual ?? expected);
          if (waitForMe && startedItem.current === current.id && bufferingFor > WAIT_AFTER_MS && behind >= WAIT_BEHIND_SECONDS && behind <= WAIT_MAX_BEHIND_SECONDS && !offline && document.visibilityState === "visible" && waitsSent.current.length < MAX_WAITS && now - (waitsSent.current.at(-1) ?? 0) > 20_000) {
            waitsSent.current.push(now);
            const at = Math.max(0, Math.min(actual ?? expected, expected));
            note(`wait: buffering for ${(bufferingFor / 1000).toFixed(1)} s, so the room waits at ${at.toFixed(1)} s`);
            void send({ type: "wait", position: at, itemId: current.id });
          }
          // A viewer whose tab slept past the end still moves the room on.
          if (duration > 0 && expected > duration + 3) finish();
        }
      }
      if (leadIn && !leadFrom.current) leadFrom.current = Math.ceil((playback.updatedAt - serverNow) / 1000);
      if (!leadIn) leadFrom.current = 0;
      if (leadIn) {
        clearTimeout(startTimer);
        startTimer = setTimeout(sync, Math.max(0, playback.updatedAt - serverNow) + 10);
      }
      const actual = joined ? handle.time() : undefined;
      const behind = joined && playback.playing && !leadIn && actual !== undefined ? Math.round(expected - actual) : 0;
      setClock({ itemId: current.id, time: Math.min(actual ?? expected, duration || Infinity), duration, behind });
      setStartsIn(leadIn ? Math.ceil((playback.updatedAt - serverNow) / 1000) : 0);
    };
    sync();
    const timer = setInterval(sync, SYNC_INTERVAL_MS);
    return () => { clearInterval(timer); clearTimeout(startTimer); };
  }, [joined, held, current, playback, roomTime, finish, clockOffset, embedTap, note, name, send, offline, waitForMe]);

  // A wait ends by itself when its viewer caught up. If they left, or it drags on, anyone ends it.
  const waitingFor = playback && !playback.playing ? playback.waitingFor : undefined;
  const waiterHere = Boolean(waitingFor && room?.viewers.some(viewer => viewer.name === waitingFor));
  // Counted from when the wait began, so the room updates that keep arriving meanwhile don't restart it.
  const waitBegan = waitingFor ? playback?.updatedAt : undefined;
  const waitPosition = playback?.position;
  const currentId = current?.id;
  useEffect(() => {
    if (!waitingFor || !joined || waitingFor === name || !currentId || waitBegan === undefined || waitPosition === undefined) return;
    const limit = waiterHere ? WAIT_LIMIT_MS + 5000 : 5000;
    const elapsed = Date.now() + clockOffset.current - waitBegan;
    const timer = setTimeout(() => void send({ type: "resume", position: waitPosition, itemId: currentId }), Math.max(0, limit - elapsed));
    return () => clearTimeout(timer);
  }, [waitingFor, waiterHere, joined, name, currentId, waitBegan, waitPosition, send, clockOffset]);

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
    document.title = current ? `${playback?.playing ? "▶" : "❚❚"} ${displayTitle(current.title)} · Watch Together` : "Watch Together";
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
    unlockAudio();
    player.current?.prime(Boolean(playback?.playing));
    setJoined(true);
    showChrome();
  }, [showChrome, playback?.playing]);
  const togglePlay = useCallback(() => {
    if (!playback || !current) return;
    if (!joined) join();
    // Paused only here while the room plays: the button brings this viewer back rather than pausing everyone.
    if (held && playback.playing) { setHeld(false); return; }
    void send({ type: playback.playing ? "pause" : "play", position: roomTime(), itemId: current.id });
  }, [playback, current, send, roomTime, joined, join, held]);
  useEffect(() => setHeld(false), [current?.id]);
  const seekBy = useCallback((delta: number) => {
    if (!current) return;
    const duration = liveClock.duration || Infinity;
    void send({ type: "seek", position: Math.max(0, Math.min(roomTime() + delta, duration - 1)), itemId: current.id });
  }, [current, liveClock.duration, roomTime, send]);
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
  /** The Jellyfin dialog lives outside the player, so full screen ends first or it would stay hidden. */
  const openJellyfin = useCallback(() => {
    if (windowFill) setWindowFill(false);
    if (document.fullscreenElement) void document.exitFullscreen();
    setJellyfinOpen(true);
  }, [windowFill]);
  /** Throws this viewer's player away and loads the video again at the room's position. */
  const reloadVideo = () => {
    setStall(null);
    setProblem(null);
    setEmbedTap(false);
    lastSeek.current = 0;
    progress.current = { time: -1, at: 0 };
    setReloadKey(value => value + 1);
  };
  // A player that hangs (YouTube on iPad can, after the room paused while it was still loading)
  // is reloaded once by itself per video, before anyone has to reach for the button.
  const autoReloadedFor = useRef<string | null>(null);
  const stuckSeconds = stall?.seconds ?? 0;
  useEffect(() => {
    if (!current || stuckSeconds < AUTO_RELOAD_AFTER_S || autoReloadedFor.current === current.id) return;
    autoReloadedFor.current = current.id;
    note(`stuck: no progress for ${stuckSeconds} s, reloading the player by itself`);
    // Replacing a video after the tap has expired makes Safari reject the next play().
    // Keep the manual reload as a full retry, including a fresh Jellyfin playback session.
    if (player.current?.reloadNativeHls?.()) {
      progress.current = { time: -1, at: 0 };
      lastSeek.current = 0;
      setStall(null);
      player.current.seek(roomTime());
    } else reloadVideo();
  });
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
    const artwork = current.source.kind === "youtube" ? [{ src: `https://i.ytimg.com/vi/${current.source.videoId}/hqdefault.jpg`, sizes: "480x360", type: "image/jpeg" }]
      : current.source.kind === "jellyfin" && readSession()?.server === current.source.server ? [{ src: posterUrl(current.source.server, current.source.itemId, 480), type: "image/jpeg" }] : [];
    try { session.metadata = new MediaMetadata({ title: displayTitle(current.title), artist: "Watch Together", artwork }); } catch { /* unsupported */ }
    session.playbackState = playback?.playing && !held ? "playing" : "paused";
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      // The device asks for these by itself too (headphones unplugged, a phone call), so they only
      // ever pause and resume this viewer. The room's own button still pauses everyone.
      ["play", () => { if (held) setHeld(false); else if (!playback?.playing) togglePlay(); }],
      ["pause", () => { if (playback?.playing) setHeld(true); }],
      ["nexttrack", skip],
      ["seekbackward", () => seekBy(-SEEK_STEP_SECONDS)],
      ["seekforward", () => seekBy(SEEK_STEP_SECONDS)],
      ["seekto", details => { if (details.seekTime !== undefined) void send({ type: "seek", position: Math.max(0, details.seekTime), itemId: current.id }); }],
    ];
    for (const [action, handler] of handlers) { try { session.setActionHandler(action, handler); } catch { /* unsupported action */ } }
    return () => { for (const [action] of handlers) { try { session.setActionHandler(action, null); } catch { /* unsupported action */ } } };
  }, [current, joined, held, playback?.playing, togglePlay, skip, seekBy, send]);
  // The lock screen and Control Center show how far into the video everyone is.
  const sessionDuration = Math.round(liveClock.duration);
  const sessionAt = Math.floor(liveClock.time / 5);
  useEffect(() => {
    if (!("mediaSession" in navigator) || !joined || !sessionDuration) return;
    try {
      navigator.mediaSession.setPositionState?.({ duration: sessionDuration, position: Math.min(sessionDuration, Math.max(0, roomTime())), playbackRate: playback?.playing ? playback.rate ?? 1 : 1 });
    } catch { /* unsupported or out of range */ }
  }, [joined, sessionDuration, sessionAt, playback?.playing, playback?.rate, roomTime]);

  useWakeLock(joined && Boolean(playback?.playing) && !held);
  useRotateToFill(joined && Boolean(current), isFullscreen, value => { if (value) setWindowFill(true); else if (windowFill) setWindowFill(false); });

  /** Adds links one after another, so they queue in order, and says how many went in. */
  const addEntries = useCallback(async (entries: QueueEntry[], playNext = false) => {
    let added = 0;
    for (const entry of playNext ? [...entries].reverse() : entries) if (await send({ type: "add", ...entry, ...(playNext ? { playNext } : {}) })) added++;
    if (added) toast.add({ title: added === 1 ? "Added to the queue" : `Added ${added} videos to the queue`, type: "success" });
    return added;
  }, [send]);
  const addLinks = useCallback(async (links: string[], playNext = false) => {
    // A pasted Jellyfin link has no name the server can read; a signed-in viewer looks it up first.
    const entries = await Promise.all(links.map(async (url): Promise<QueueEntry> => {
      const session = readSession();
      let source;
      try { source = parseVideoLink(url).source; } catch { return { url, title: "" }; }
      if (source.kind !== "jellyfin" || session?.server !== source.server) return { url, title: "" };
      const found = await libraryItem(session, source.itemId).catch(() => null);
      const duration = found ? itemSeconds(found) : undefined;
      return found ? { url, title: itemTitle(found), ...(duration ? { duration } : {}) } : { url, title: "" };
    }));
    return addEntries(entries.map(({ title, ...rest }) => (title ? { title, ...rest } : rest)), playNext);
  }, [addEntries]);
  const dragging = usePasteAndDrop(links => void addLinks(links));
  // Links in the address (?add=…, or shared from another app) join the queue once, then leave the address.
  const addressRead = useRef(false);
  useEffect(() => {
    if (!room || addressRead.current) return;
    addressRead.current = true;
    const links = linksInAddress(window.location.search);
    if (!links.length) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    void addLinks(links);
  }, [room, addLinks]);

  // Messages from the others: a mention of this viewer or a reaction gives a short buzz where phones can.
  const newestMessage = room?.messages.at(-1)?.id;
  const seenBefore = useSeenMessages(token, newestMessage);
  const buzzedUpTo = useRef<number | null>(null);
  useEffect(() => {
    if (!room || newestMessage === undefined) return;
    if (buzzedUpTo.current === null) { buzzedUpTo.current = newestMessage; return; }
    const fresh = room.messages.filter(message => message.id > buzzedUpTo.current! && message.name !== name);
    buzzedUpTo.current = newestMessage;
    if (fresh.some(message => mentions(message.text, name) || message.reply?.name === name)) buzz([40, 60, 40]);
    else if (fresh.some(message => isReaction(message.text))) buzz(18);
  }, [newestMessage, room, name]);
  // Back in a room after a while: say how much chat came in meanwhile.
  const caughtUp = useRef(false);
  useEffect(() => {
    if (!room || caughtUp.current) return;
    caughtUp.current = true;
    const missed = seenBefore ? room.messages.filter(message => message.id > seenBefore && !isReaction(message.text)).length : 0;
    if (missed) toast.add({ title: missed === 1 ? "1 new message since you were here" : `${missed} new messages since you were here`, description: "They're marked in the chat.", type: "info" });
  }, [room, seenBefore]);

  const currentVideoId = current ? youtubeIdOf(current) : null;
  const closeComments = useCallback(() => setComments(null), []);
  const openComments = useCallback(() => {
    if (!current || !currentVideoId) return;
    commentsOpenedFor.current = current.id;
    setCommentsOffer(null);
    setComments(open => (open?.itemId === current.id ? null : { itemId: current.id, videoId: currentVideoId, title: displayTitle(current.title) }));
  }, [current, currentVideoId]);
  // Near the end of a video its comments are offered once, as a small chip, like the end screen of a
  // YouTube video. A tap opens them; they stay open after the last video ends; the next video closes them.
  const nearEnd = liveClock.duration > 0 && liveClock.duration - liveClock.time <= END_COMMENTS_SECONDS && liveClock.time > 0;
  useEffect(() => {
    if (!endComments || !joined || !nearEnd || !current || !currentVideoId || commentsOpenedFor.current === current.id) return;
    commentsOpenedFor.current = current.id;
    setCommentsOffer(current.id);
  }, [endComments, joined, nearEnd, current, currentVideoId]);
  useEffect(() => {
    if (current) setComments(open => (open && open.itemId !== current.id ? null : open));
    setCommentsOffer(offer => (offer && offer !== current?.id ? null : offer));
  }, [current]);

  // Hold V to talk in the call while muted, as with push to talk in games. Space stays play and pause.
  const holdToTalk = call.holdToTalk;
  useEffect(() => {
    const typing = (event: KeyboardEvent) => (event.target as Element | null)?.closest?.("input, textarea, [contenteditable='true']");
    const down = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "v" || event.repeat || event.metaKey || event.ctrlKey || event.altKey || typing(event)) return;
      holdToTalk(true);
    };
    const up = (event: KeyboardEvent) => { if (event.key.toLowerCase() === "v") holdToTalk(false); };
    const release = () => holdToTalk(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); window.removeEventListener("blur", release); };
  }, [holdToTalk]);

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

  const shownTime = scrub ?? liveClock.time;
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
  const isJellyfin = current?.source.kind === "jellyfin";
  const watchingCount = room.viewers.filter(viewer => !viewer.away).length;
  const othersBuffering = room.viewers.filter(viewer => viewer.buffering && viewer.name !== name).map(viewer => viewer.name);
  const othersTyping = [...new Set(room.viewers.filter(viewer => viewer.typing && viewer.name !== name).map(viewer => viewer.name))];
  const chatProps = {
    messages: room.messages, name, offset: clockOffset.current, onSay: say, onTyping: markTyping, typing: othersTyping,
    people: [...new Set(room.viewers.map(viewer => viewer.name))], newAfter: seenBefore,
  };

  const topNotice: { text: string; spinner?: boolean; action?: { label: string; run(): void } } | null = !joined ? null
    : embedTap ? { text: "Tap the video once to start it. YouTube here only starts from a tap inside the player." }
    : waitingFor && current ? {
      text: waitingFor === name ? "Everyone waits while your video loads…" : `Waiting for ${waitingFor} to catch up…`, spinner: true,
      action: { label: "Play anyway", run: () => void send({ type: "resume", position: playback.position, itemId: current.id }) },
    }
    : othersBuffering.length && playback.playing ? { text: `${listNames(othersBuffering)} ${othersBuffering.length === 1 ? "is" : "are"} buffering…`, spinner: true }
    : startsIn > 0 ? { text: `Starting in ${startsIn}` }
    : null;

  const controlsBar = (
    <>
      <input
          type="range"
          aria-label="Position"
          className="h-6 w-full accent-white disabled:opacity-40"
          min={0}
          max={Math.max(liveClock.duration, 1)}
          step={1}
          value={Math.min(shownTime, Math.max(liveClock.duration, 1))}
          disabled={!current || !liveClock.duration}
          onChange={event => setScrub(Number(event.target.value))}
          onPointerUp={commitScrub}
          onKeyUp={commitScrub}
          onBlur={commitScrub}
        />
        <div className="flex items-center gap-1.5 sm:gap-2">
          <Button variant="ghost" size="icon" className={touchButton} aria-label={playLabel} disabled={!current} onClick={togglePlay}>
            {playback.playing ? <Pause /> : <Play />}
          </Button>
          <Button variant="ghost" size="icon" className={touchButton} aria-label="Back 10 seconds for everyone" title="Back 10 s for everyone" disabled={!current || !liveClock.duration}
            onClick={() => { seekBy(-SEEK_STEP_SECONDS); showFlash(`◀◀ ${SEEK_STEP_SECONDS} s`, "left"); }}>
            <RotateCcw />
          </Button>
          {/* Phones skip from under the video, where there is room. */}
          <Button variant="ghost" size="icon" className={`${touchButton} max-sm:hidden`} aria-label="Skip to the next video" disabled={!current} onClick={skip}>
            <SkipForward />
          </Button>
          <span className="text-xs tabular-nums text-white/80">{formatTime(shownTime)} / {liveClock.duration ? formatTime(liveClock.duration) : "--:--"}</span>
          {Math.abs(liveClock.behind) >= 3 && scrub === null ? (
            <span className="hidden rounded bg-white/15 px-1.5 py-0.5 text-[11px] text-white/90 sm:inline" title="How far your player is from everyone else. It catches up on its own.">
              {liveClock.behind > 0 ? `${liveClock.behind} s behind` : `${-liveClock.behind} s ahead`}
            </span>
          ) : null}
          <span className="flex-1" />
          <Button variant="ghost" size="icon" className={touchButton} aria-label={muted ? "Unmute on this device" : "Mute on this device"} onClick={() => setMuted(value => !value)}>
            {muted || volume === 0 ? <VolumeX /> : <Volume2 />}
          </Button>
          <input type="range" aria-label="Volume on this device" className="hidden w-24 accent-white sm:[@media(pointer:fine)]:block" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={event => { setMuted(false); setVolume(Number(event.target.value)); }} />
          <Button variant="ghost" size="icon" className={`${touchButton} hidden md:inline-flex`} aria-label={theater ? "Show the queue beside the video" : "Theater mode"} aria-pressed={theater} onClick={() => setTheater(!theater)}>
            {theater ? <Columns2 /> : <RectangleHorizontal />}
          </Button>
          {current && !isYouTube ? (
            <Button variant="ghost" size="icon" className={`${touchButton} hidden sm:inline-flex`} aria-label="Picture in picture" onClick={() => player.current?.pictureInPicture()}>
              <PictureInPicture2 />
            </Button>
          ) : null}
          {isFullscreen ? <Reactions onReact={say} compact /> : null}
          {isYouTube || isJellyfin ? (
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
    <section aria-label={callOnly ? "Call only" : "Player"} className="min-w-0">
      <div
        ref={stage}
        tabIndex={-1}
        className={`outline-none ${windowFill ? "fixed inset-0 z-50 h-dvh" : "relative mx-auto"} w-full overflow-hidden bg-black ${isFullscreen && !controlsShown ? "cursor-none [&_*]:cursor-none" : ""} ${isFullscreen ? (windowFill ? "" : "h-full") : `aspect-video sm:rounded-lg ${theater ? "max-w-[calc((100dvh-8rem)*16/9)]" : "lg:max-w-[calc((100dvh-7rem)*16/9)]"} ${callOnly ? "max-sm:min-h-[60dvh]" : comments && !current ? "max-sm:min-h-[70dvh]" : ""}`}`}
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
              onProblem={(kind, detail) => {
                if (kind) note(`problem reported: ${kind}${detail ? ` (${detail})` : ""}`);
                if (kind === null) setProblem(null);
                else if (kind === "blocked") setJoined(false);
                // A browser that already played here starts later videos from a script too; only iOS asks again.
                else if (kind === "needs-tap") { if (!everPlayed.current || !canSetMediaVolume()) setEmbedTap(true); }
                else setProblem({ itemId: current.id, kind, ...(detail ? { detail } : {}) });
              }} />
            {dim > 0 ? <div className="pointer-events-none absolute inset-0 bg-black" style={{ opacity: dim }} aria-hidden="true" /> : null}
            {/* YouTube shows its own title, "More videos" and logo while paused; a soft fade keeps them out of the way. */}
            {isYouTube && joined && !embedTap ? (
              <div aria-hidden="true" className={`pointer-events-none absolute inset-0 transition-opacity duration-500 ${!playback.playing || controlsShown ? "opacity-100" : "opacity-0"}`}>
                <div className="absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black from-45% to-transparent sm:h-24" />
                <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black from-45% to-transparent sm:h-24" />
              </div>
            ) : null}
            {/* Blocks the embed's own controls, so nobody leaves sync by using them. */}
            <button
              type="button"
              data-stage-cover
              aria-label={joined ? playLabel : "Join playback"}
              className={`absolute inset-0 cursor-pointer select-none [-webkit-touch-callout:none] ${isFullscreen ? "touch-none" : "touch-manipulation"} ${embedTap && joined ? "pointer-events-none" : ""}`}
              onClick={stageClick}
              onPointerDown={event => {
                startHold(event);
                // In full screen, swiping up or down on the left dims the picture; on the right it sets the volume.
                if (isFullscreen && joined && event.pointerType === "touch") {
                  const box = event.currentTarget.getBoundingClientRect();
                  swipe.current = { x: event.clientX, y: event.clientY, side: event.clientX - box.left < box.width / 2 ? "dim" : "volume", start: 0, active: false };
                }
              }}
              onPointerMove={event => {
                const gesture = swipe.current;
                if (!gesture) return;
                const dy = gesture.y - event.clientY;
                if (!gesture.active) {
                  if (Math.abs(dy) < 14 || Math.abs(dy) < Math.abs(event.clientX - gesture.x)) return;
                  gesture.active = true;
                  gesture.start = gesture.side === "dim" ? dim : muted ? 0 : volume;
                  clearTimeout(hold.current.timer);
                  hold.current.suppressClick = true;
                }
                const height = event.currentTarget.getBoundingClientRect().height || 1;
                if (gesture.side === "dim") {
                  const next = Math.min(0.8, Math.max(0, gesture.start - dy / height));
                  setDim(next);
                  showFlash(next < 0.02 ? "Full brightness" : `Dimmed ${Math.round((next / 0.8) * 100)}%`, "left");
                } else if (!canSetMediaVolume() && isYouTube) {
                  showFlash("Use the volume buttons", "right");
                } else {
                  const next = Math.min(1, Math.max(0, gesture.start + dy / height));
                  setMuted(false);
                  setVolume(Math.round(next * 20) / 20);
                  showFlash(`Volume ${Math.round(next * 100)}%`, "right");
                }
              }}
              onPointerUp={() => { swipe.current = null; endHold(); }}
              onPointerCancel={() => { swipe.current = null; endHold(); }}
              onPointerLeave={endHold}
              onContextMenu={event => event.preventDefault()}
            />
            <ChatOverlay messages={room.messages} offset={clockOffset.current} showText={!(isFullscreen && fullscreenChat)} raised={controlsShown && joined} />
            {flash ? (
              <div key={flash.key} className={`pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full bg-black/60 px-4 py-2 text-sm font-semibold text-white ${flash.side === "left" ? "left-[12%]" : flash.side === "right" ? "right-[12%]" : "left-1/2 -translate-x-1/2 top-6 translate-y-0"}`}>
                {flash.text}
              </div>
            ) : null}
            {isFullscreen && fullscreenChat && !comments ? (
              <div className="absolute top-3 right-3 bottom-28 z-10 flex w-80 max-w-[45%]">
                <Chat {...chatProps} overlay />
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
            {problem?.itemId === current.id && problem.kind === "needs-jellyfin" ? (
              <PlayerNotice
                title="Connect Jellyfin to watch this"
                detail={current.source.kind === "jellyfin" ? `This video uses ${current.source.server}. Only sign in if you trust this server. To switch servers, sign out first.` : ""}
              >
                <NoticeButton onClick={openJellyfin}><Link2 /> Connect Jellyfin</NoticeButton>
                <NoticeButton onClick={skip}><SkipForward /> Skip for everyone</NoticeButton>
              </PlayerNotice>
            ) : problem?.itemId === current.id && problem.kind === "jellyfin-error" ? (
              <PlayerNotice title="Jellyfin didn't start this video" detail={`${problem.detail ?? "Jellyfin couldn't start this video."} Everyone else keeps watching.`}>
                <NoticeButton onClick={reloadVideo}><RefreshCw /> Try again</NoticeButton>
                <NoticeLink href={originalLink(current, liveClock.time)}><ExternalLink /> Open in Jellyfin</NoticeLink>
                <NoticeButton onClick={skip}><SkipForward /> Skip for everyone</NoticeButton>
              </PlayerNotice>
            ) : problem?.itemId === current.id ? (
              <PlayerNotice
                title="This device can't play this video"
                detail="The file is probably encoded as AV1 or VP9, or its server refused the download. An H.264 .mp4 plays everywhere. Everyone else keeps watching."
              >
                <NoticeButton onClick={reloadVideo}><RefreshCw /> Try again</NoticeButton>
                <NoticeLink href={originalLink(current, liveClock.time)}><ExternalLink /> Open the file</NoticeLink>
                <NoticeButton onClick={skip}><SkipForward /> Skip for everyone</NoticeButton>
              </PlayerNotice>
            ) : held && joined && playback?.playing ? (
              <PlayerNotice title="Paused on this device" detail="Your device paused the video, for example because headphones were unplugged or a call came in. Everyone else keeps watching.">
                <NoticeButton onClick={() => setHeld(false)}><Play /> Catch up with everyone</NoticeButton>
              </PlayerNotice>
            ) : stall && joined && !embedTap && !details ? (
              <PlayerNotice
                title={`Stuck loading for ${stall.seconds} s`}
                detail={`Your player is at ${formatTime(stall.at)}; everyone else is at ${formatTime(stall.roomAt)}. ${isYouTube ? "YouTube sometimes stalls after a jump or on a slow connection." : "The video's server may be slow or have stopped sending data."} Only you are affected.`}
              >
                <NoticeButton onClick={reloadVideo}><RefreshCw /> Reload video</NoticeButton>
                <NoticeButton onClick={catchUp}><SkipForward /> Jump to everyone</NoticeButton>
                <NoticeLink href={originalLink(current, stall.roomAt)}><ExternalLink /> {isYouTube ? "Open on YouTube" : isJellyfin ? "Open in Jellyfin" : "Open the file"}</NoticeLink>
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
            {joined && startsIn > 0 && leadFrom.current >= 2 ? (
              // Everyone sees the same three, two, one, so the room starts as one.
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2" role="status" aria-label={`Starting in ${startsIn}`}>
                <span key={startsIn} className="watch-count text-7xl font-bold tabular-nums text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.8)] sm:text-8xl">{startsIn}</span>
                <span className="rounded-full bg-black/60 px-3 py-1 text-xs text-white/90">Starting together</span>
              </div>
            ) : null}
            {/* One notice at a time, the one that needs this viewer most. */}
            {topNotice ? (
              <div className={`absolute top-3 left-3 z-20 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-full bg-black/75 py-1 text-xs text-white shadow-lg backdrop-blur-sm ${topNotice.action ? "pr-1 pl-3" : "pointer-events-none px-3"}`} role="status">
                {topNotice.spinner ? <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" /> : null}
                <span className="truncate">{topNotice.text}</span>
                {topNotice.action ? (
                  <button type="button" className="shrink-0 rounded-full bg-white/15 px-2.5 py-1 font-medium hover:bg-white/25" onClick={topNotice.action.run}>{topNotice.action.label}</button>
                ) : null}
              </div>
            ) : null}
            {commentsOffer === current.id && !comments && joined ? (
              <div className="absolute top-3 right-3 z-20 flex items-center rounded-full bg-black/75 text-xs text-white shadow-lg ring-1 ring-white/15 backdrop-blur-sm">
                <button type="button" className="flex items-center gap-1.5 rounded-l-full py-1.5 pr-1.5 pl-3 font-medium hover:bg-white/10" onClick={openComments}>
                  <MessageSquareText className="size-3.5" /> Comments
                </button>
                <button type="button" aria-label="No comments" className="rounded-r-full py-1.5 pr-2.5 pl-1 text-white/70 hover:bg-white/10 hover:text-white" onClick={() => setCommentsOffer(null)}>
                  <X className="size-3.5" />
                </button>
              </div>
            ) : null}
            {!joined ? (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 p-4 text-center">
                <span className="rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground">Tap to join playback</span>
                <span className="text-xs text-white/70">{watchingCount > 1 ? `${watchingCount} people are watching` : "Your browser needs one tap before it plays sound"}</span>
              </div>
            ) : null}
          </>
        ) : callOnly ? null : (
          <div className="flex size-full flex-col items-center justify-center gap-1 p-6 text-center text-white/70">
            <p className="text-sm">Nothing is playing.</p>
            <p className="text-xs">Add a YouTube or video file link to start.</p>
          </div>
        )}
        {comments && !commentsBelow ? (
          <CommentsPanel token={token} videoId={comments.videoId} title={comments.title} placement={current ? "float" : "fill"}
            autoOpen={endComments} onAutoOpen={setEndComments} onClose={closeComments}
            // Outside full screen the room chat sits right below, so the panel needs no way to it.
            onWrite={joined && isFullscreen && !composing ? () => setComposing(true) : undefined} />
        ) : null}
        {composing ? (
          <QuickSay name={name} onSay={say} onTyped={() => { typedAt.current = Date.now(); markTyping(true); }}
            onDone={() => { markTyping(false); setComposing(false); stage.current?.focus({ preventScroll: true }); }} />
        ) : null}
        <CallDock callOnly={callOnly} call={call} name={name} duck={duck} onDuck={setDuck} raised={controlsShown && joined && Boolean(current)} />
      </div>

      {comments && commentsBelow ? (
        <CommentsPanel token={token} videoId={comments.videoId} title={comments.title} placement="inline"
          autoOpen={endComments} onAutoOpen={setEndComments} onClose={closeComments} />
      ) : null}
      <div className={`mx-auto px-3 sm:px-0 ${theater ? "max-w-[calc((100dvh-8rem)*16/9)]" : "lg:max-w-[calc((100dvh-7rem)*16/9)]"}`}>
        {current?.source.kind === "jellyfin" ? <div className="mt-2"><JellyfinQuality server={current.source.server} /></div> : null}
        {current && (canSetMediaVolume() || (current.source.kind === "file" && isOwnUpload(current.source.url))) ? (
          <label className="mt-2 flex items-center gap-3 text-xs text-muted-foreground sm:[@media(pointer:fine)]:hidden">
            Video volume
            <input type="range" className="h-8 min-w-0 flex-1 accent-white" min={0} max={1} step={0.05} value={muted ? 0 : volume}
              onChange={event => { setMuted(false); setVolume(Number(event.target.value)); }} />
            <span className="w-9 text-right tabular-nums">{Math.round((muted ? 0 : volume) * 100)}%</span>
          </label>
        ) : null}
        {current ? (
          <div className="mt-2 flex min-w-0 items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-semibold" title={current.title}>{displayTitle(current.title)}</p>
              <p className="truncate text-xs text-muted-foreground">
                {current.addedBy ? `Added by ${current.addedBy}` : null}
                {current.addedBy && state.lastEvent ? " · " : null}
                {state.lastEvent ? <Activity event={state.lastEvent} offset={clockOffset.current} /> : null}
              </p>
            </div>
            <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground sm:hidden" aria-label="Skip to the next video" onClick={skip}>
              <SkipForward /> Next
            </Button>
            <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground hover:text-destructive" aria-label="Remove current video" title="Remove this video for everyone"
              onClick={() => void send({ type: "remove", itemId: current.id })}>
              <Trash2 /> <span className="hidden sm:inline">Remove</span>
            </Button>
          </div>
        ) : state.lastEvent ? <p className="mt-2 text-xs text-muted-foreground"><Activity event={state.lastEvent} offset={clockOffset.current} /></p> : null}
      </div>
    </section>
  );

  const queueSection = (
    <aside aria-label="Queue" className="min-w-0 self-start rounded-lg border p-2.5 sm:p-3">
      <AddVideo onAdd={addLinks} hasQueue={Boolean(current)} />
      <Button type="button" variant="outline" className="mt-1.5 h-10 w-full sm:h-9" onClick={openJellyfin}><ListPlus /> Add from Jellyfin</Button>
      <JellyfinPanel open={jellyfinOpen} onOpenChange={setJellyfinOpen} onAdd={addEntries} hasQueue={Boolean(current)} />
      {notice ? <p role="alert" className="mt-2 text-sm text-destructive">{notice}</p> : null}
      <div className="mt-3 flex items-center justify-between gap-1">
        <h2 className="text-sm font-semibold">Up next <span className="font-normal text-muted-foreground">· {state.queue.length}</span></h2>
        <span className="flex items-center">
          {state.queue.length > 2 ? (
            <Button variant="ghost" size="xs" className="pointer-coarse:h-9 pointer-coarse:px-3" onClick={() => void send({ type: "shuffle" })}><Shuffle /> Shuffle</Button>
          ) : null}
          {state.queue.length > 1 ? (
            <Button variant="ghost" size="xs" className="pointer-coarse:h-9 pointer-coarse:px-3" onClick={() => { if (window.confirm(`Remove all ${state.queue.length} videos from Up next?`)) void send({ type: "clear" }); }}>
              <X /> Clear
            </Button>
          ) : null}
        </span>
      </div>
      {state.queue.length ? (
        <QueueList queue={state.queue} name={name} onSend={send} />
      ) : <p className="mt-1.5 text-sm text-muted-foreground">Nothing queued yet. Paste several links, or a playlist, to fill it.</p>}
      {state.history?.length ? (
        <PlayedList history={state.history} offset={clockOffset.current} onQueue={item => void send({ type: "add", url: item.url, ...(item.source.kind === "jellyfin" ? { title: item.title, ...(item.duration ? { duration: item.duration } : {}) } : {}) })} />
      ) : null}
    </aside>
  );

  const here = room.viewers.filter(viewer => !viewer.away);
  return (
    <Shell wide>
      <header className="mb-2 flex items-center justify-between gap-2 px-3 sm:px-0">
        <h1 className="min-w-0 truncate text-base font-semibold">Watch Together</h1>
        <div className="flex shrink-0 items-center gap-1.5">
          <ViewerList viewers={room.viewers} name={name} onRename={setName} waitForMe={waitForMe} onWaitForMe={setWaitForMe} />
          {call.joined ? (
            <Button variant="destructive-subtle" size="sm" className="pointer-coarse:h-10" onClick={call.leave}><PhoneOff /> <span className="max-sm:hidden">Leave call</span></Button>
          ) : (
            <Button variant="outline" size="sm" className="pointer-coarse:h-10" disabled={call.joining} onClick={() => void call.join()}
              aria-label={call.others.length ? `Join the call (${call.others.length} in it)` : "Start a call"}>
              <Video /> <span className="max-sm:hidden">{call.joining ? "Starting…" : call.others.length ? `Join call · ${call.others.length}` : "Call"}</span>
              {call.others.length ? <span className="text-xs sm:hidden">{call.others.length}</span> : null}
            </Button>
          )}
          <ShareLink />
        </div>
      </header>

      {theater ? (
        // The panels below line up with the video above them; chat comes first, it is what people use while watching.
        <div className="grid gap-3">
          {playerSection}
          <div className="mx-auto grid w-full max-w-[calc((100dvh-8rem)*16/9)] gap-3 px-3 sm:px-0 md:grid-cols-2">
            <Chat {...chatProps} />
            {queueSection}
          </div>
        </div>
      ) : (
        // Wide screens and iPads: beside the video, who's here and what's next above the chat, as tall
        // as the window; the full queue under the video. Phones: the video, then chat, then the queue.
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start">
          <div className="min-w-0 lg:col-start-1 lg:row-start-1">{playerSection}</div>
          <div className="min-w-0 px-3 sm:px-0 lg:sticky lg:top-3 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:flex lg:h-[calc(100dvh-4rem)] lg:max-h-[60rem] lg:flex-col lg:gap-3">
            <div className="hidden shrink-0 rounded-lg border p-2.5 lg:block">
              <People viewers={room.viewers} name={name} />
              {state.queue.length ? (
                <UpNextPreview queue={state.queue} onPlay={itemId => void send({ type: "playNow", itemId })} />
              ) : null}
            </div>
            <Chat {...chatProps} docked />
          </div>
          <div className="min-w-0 px-3 sm:px-0 lg:col-start-1 lg:row-start-2">{queueSection}</div>
        </div>
      )}
      {offline ? (
        <div role="status" className="fixed inset-x-0 bottom-4 z-[70] mx-auto flex w-fit items-center gap-2 rounded-full bg-amber-400 px-4 py-2 text-sm font-medium text-black shadow-lg">
          <WifiOff className="size-4" /> You're offline. Reconnecting…
        </div>
      ) : null}
      {dragging ? (
        <div aria-hidden="true" className="pointer-events-none fixed inset-3 z-[80] flex items-center justify-center rounded-2xl border-2 border-dashed border-white/60 bg-black/60 text-lg font-semibold text-white backdrop-blur-sm">
          Drop a link to add it to the queue
        </div>
      ) : null}
      {namePrompt ? (
        <NamePrompt name={name} others={here.map(viewer => viewer.name).filter(other => other !== name)}
          onDone={value => { setName(value); setNamePrompt(false); }} />
      ) : null}
      <details className="mx-auto mt-4 hidden w-fit text-center text-xs text-muted-foreground [@media(pointer:fine)]:block">
        <summary className="cursor-pointer select-none hover:text-foreground">Keyboard shortcuts</summary>
        <p className="mt-2 max-w-2xl">Space play/pause · ← → 10 s · N next · F full screen · M mute · T theater · Enter write a message, even in full screen · C chat in full screen · D playback details · Double-click the sides to jump · Hold for 2× · Paste a link anywhere to queue it · Hold V to talk in a call while muted</p>
      </details>
    </Shell>
  );
}

const PLAYED_HOW: Record<PlayedItem["how"], string> = { finished: "Finished", skipped: "Skipped", removed: "Removed", replaced: "Switched away" };

/** What the room watched before, newest first, so anyone can put a video back in the queue. */
function PlayedList({ history, offset, onQueue }: { history: PlayedItem[]; offset: number; onQueue(item: QueueItem): void }) {
  const now = Date.now() + offset;
  return (
    <details className="group mt-3 border-t pt-2.5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <span>Played <span className="font-normal text-muted-foreground">· {history.length}</span></span>
        <span className="text-xs font-normal text-muted-foreground group-open:hidden">Show</span>
        <span className="hidden text-xs font-normal text-muted-foreground group-open:inline">Hide</span>
      </summary>
      <ol className="mt-2 grid max-h-72 grid-cols-[minmax(0,1fr)] gap-1 overflow-y-auto">
        {history.map(entry => (
          <li key={`${entry.item.id}-${entry.at}`} className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted/60">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm" title={entry.item.title}>{displayTitle(entry.item.title)}</p>
              <p className="truncate text-xs text-muted-foreground">
                {PLAYED_HOW[entry.how]} {shortAgo(now - entry.at) === "now" ? "just now" : `${shortAgo(now - entry.at)} ago`}
                {entry.item.addedBy ? ` · added by ${entry.item.addedBy}` : ""}
              </p>
            </div>
            <Button variant="ghost" size="xs" aria-label={`Queue ${displayTitle(entry.item.title)} again`} title="Queue again" onClick={() => onQueue(entry.item)}>
              <ListPlus /> Again
            </Button>
          </li>
        ))}
      </ol>
    </details>
  );
}

type ChatProps = {
  messages: ChatMessage[]; name: string; offset: number; onSay(text: string, replyTo?: number): Promise<boolean>;
  /** Reports whether this viewer is writing, so the others see "… is typing". */
  onTyping(active: boolean): void;
  /** Who else is writing right now. */
  typing: string[];
  /** Everyone in the room, for @mentions. */
  people: string[];
  /** Messages after this id arrived since this device was last here. */
  newAfter: number;
  overlay?: boolean;
  /** Beside the video on wide screens, as tall as the window. */
  docked?: boolean;
};

/** The chat panel. `overlay` draws it see-through over the fullscreen video. */
function Chat({ messages, name, offset, onSay, onTyping, typing, people, newAfter, overlay = false, docked = false }: ChatProps) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  const lastId = messages.at(-1)?.id;
  const visible = messages.filter(message => !isReaction(message.text));
  const firstNew = newAfter ? visible.find(message => message.id > newAfter && message.name !== name)?.id : undefined;
  useEffect(() => {
    const element = list.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [lastId]);
  // "@Be" offers the names that start that way; picking one completes it.
  const mention = /(?:^|\s)@([^@\n]{0,32})$/.exec(text);
  const suggestions = mention ? people.filter(person => person !== name && person.toLowerCase().startsWith(mention[1]!.toLowerCase()) && person.toLowerCase() !== mention[1]!.toLowerCase()).slice(0, 4) : [];
  const complete = (person: string) => {
    setText(value => value.replace(/@([^@\n]{0,32})$/, `@${person} `));
    field.current?.focus();
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const message = text.trim();
    if (!message || sending) return;
    setSending(true);
    pinned.current = true;
    if (await onSay(message, replyTo?.id)) { setText(""); setReplyTo(null); onTyping(false); }
    setSending(false);
  };
  const now = Date.now() + offset;
  const muted = overlay ? "text-white/60" : "text-muted-foreground";
  return (
    <section aria-label="Chat" className={overlay
      ? "flex min-h-0 w-full flex-col rounded-lg border border-white/10 bg-black/55 p-3 text-white backdrop-blur-sm"
      : `flex min-w-0 flex-col self-start rounded-lg border p-2.5 sm:p-3 ${docked ? "lg:min-h-0 lg:flex-1 lg:self-stretch" : ""}`}>
      <h2 className="text-sm font-semibold">Chat</h2>
      <ol
        ref={list}
        aria-live="polite"
        className={`mt-2 grid content-start gap-1.5 overflow-y-auto text-sm ${overlay ? "min-h-0 flex-1" : docked ? "max-h-80 min-h-24 lg:max-h-none lg:min-h-0 lg:flex-1" : "max-h-80 min-h-24"}`}
        onScroll={event => { const element = event.currentTarget; pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40; }}
      >
        {visible.length ? visible.map(message => {
          const forMe = message.name !== name && (mentions(message.text, name) || message.reply?.name === name);
          return (
            <li key={message.id} className="contents">
              {message.id === firstNew ? (
                <div className="flex items-center gap-2 py-1 text-[11px] font-medium text-primary" role="separator">
                  <span className="h-px flex-1 bg-primary/40" /> New since you were here <span className="h-px flex-1 bg-primary/40" />
                </div>
              ) : null}
              <div className={`group relative min-w-0 break-words rounded-md ${forMe ? (overlay ? "bg-white/10 px-1.5 py-1" : "bg-primary/10 px-1.5 py-1") : ""}`}>
                {message.reply ? (
                  <p className={`flex min-w-0 items-center gap-1 text-xs ${muted}`}>
                    <CornerDownRight className="size-3 shrink-0" aria-hidden="true" />
                    <span className="truncate"><span className="font-medium">{message.reply.name}</span> {message.reply.text}</span>
                  </p>
                ) : null}
                <span className={`font-semibold ${message.name === name && !overlay ? "text-primary" : ""}`}>{message.name}</span>{" "}
                <span className={`text-xs ${muted}`} title={new Date(message.at).toLocaleString()}>{shortAgo(now - message.at)}</span>
                <p className="whitespace-pre-wrap"><MessageText text={message.text} people={people} me={name} /></p>
                <button type="button" aria-label={`Reply to ${message.name}`} title="Reply"
                  className={`absolute top-0 right-0 rounded p-1 opacity-60 transition hover:opacity-100 group-hover:opacity-100 [@media(pointer:fine)]:opacity-0 ${overlay ? "hover:bg-white/15" : "hover:bg-muted"} [&_svg]:size-3.5`}
                  onClick={() => { setReplyTo(message); field.current?.focus(); }}>
                  <Reply />
                </button>
              </div>
            </li>
          );
        }) : <li className={muted}>No messages yet. Say hi.</li>}
      </ol>
      <p className={`mt-1 h-4 truncate text-xs ${muted}`} aria-live="polite">{typing.length ? `${listNames(typing)} ${typing.length === 1 ? "is" : "are"} typing…` : ""}</p>
      {replyTo ? (
        <div className={`mt-1 flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-xs ${overlay ? "bg-white/10" : "bg-muted"}`}>
          <Reply className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">Replying to <span className="font-semibold">{replyTo.name}</span>: {replyTo.text}</span>
          <button type="button" aria-label="Cancel reply" className="rounded p-0.5 hover:bg-black/10" onClick={() => setReplyTo(null)}><X className="size-3.5" /></button>
        </div>
      ) : null}
      {suggestions.length ? (
        <div className="mt-1 flex flex-wrap gap-1" role="listbox" aria-label="Mention someone">
          {suggestions.map(person => (
            <button key={person} type="button" role="option" aria-selected="false" className={`rounded-full px-2.5 py-1 text-xs font-medium ${overlay ? "bg-white/15 hover:bg-white/25" : "bg-muted hover:bg-muted/70"}`}
              onMouseDown={event => event.preventDefault()} onClick={() => complete(person)}>@{person}</button>
          ))}
        </div>
      ) : null}
      <form className="mt-1 flex gap-2" onSubmit={submit}>
        <Input ref={field} aria-label="Message" value={text} maxLength={500}
          onChange={event => { setText(event.target.value); onTyping(Boolean(event.target.value.trim())); }}
          onBlur={() => onTyping(false)}
          onKeyDown={event => { if (event.key === "Escape" && replyTo) { event.preventDefault(); setReplyTo(null); } else if (event.key === "Tab" && suggestions[0]) { event.preventDefault(); complete(suggestions[0]); } }}
          placeholder={`Message as ${name}`} autoComplete="off" enterKeyHint="send" className="h-10 sm:h-9" />
        <Button type="submit" size="icon" className="size-10 shrink-0 sm:size-9" aria-label="Send message" disabled={sending || !text.trim()}><Send /></Button>
      </form>
      <Reactions onReact={onSay} />
    </section>
  );
}

/** Whether `text` mentions `name` as "@name", in any letter case. */
function mentions(text: string, name: string) {
  const lower = text.toLowerCase();
  const at = lower.indexOf(`@${name.toLowerCase()}`);
  if (at < 0) return false;
  const after = lower[at + name.length + 1];
  return after === undefined || !/[\p{L}\p{N}]/u.test(after);
}

/** A message with every "@name" of someone in the room in bold, and "@you" highlighted. */
function MessageText({ text, people, me }: { text: string; people: string[]; me: string }) {
  const names = [...people].sort((a, b) => b.length - a.length).map(person => person.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!names.length || !text.includes("@")) return <>{text}</>;
  const parts = text.split(new RegExp(`(@(?:${names.join("|")}))`, "gi"));
  return <>{parts.map((part, index) => index % 2 === 1
    ? <span key={index} className={`font-semibold ${part.slice(1).toLowerCase() === me.toLowerCase() ? "text-primary" : ""}`}>{part}</span>
    : part)}</>;
}

function listNames(names: string[]) {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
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

function ViewerList({ viewers, name, onRename, waitForMe, onWaitForMe }: { viewers: Viewer[]; name: string; onRename(name: string): void; waitForMe: boolean; onWaitForMe(value: boolean): void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(name);
  // Only the people actually here count; a tab left in the background is "away".
  const count = Math.max(viewers.filter(viewer => !viewer.away).length, 1);
  const sorted = [...viewers].sort((a, b) => Number(Boolean(a.away)) - Number(Boolean(b.away)));
  return (
    <div className="relative">
      <Button variant="outline" size="sm" className="pointer-coarse:h-10" aria-expanded={open} aria-label={`${count} watching. Your name and who's here`} onClick={() => { setDraft(name); setOpen(value => !value); }}>
        <Users /> {count}<span className="max-sm:hidden"> watching</span>
      </Button>
      {open ? (
        <div className="absolute right-0 z-40 mt-2 w-72 rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg">
          <form onSubmit={event => { event.preventDefault(); onRename(draft); setOpen(false); }}>
            <label htmlFor="watch-name" className="text-xs font-medium text-muted-foreground">Your name</label>
            <div className="mt-1 flex gap-1.5">
              <Input id="watch-name" value={draft} maxLength={32} onChange={event => setDraft(event.target.value)} autoComplete="nickname" />
              <Button type="button" variant="outline" size="icon" aria-label="Pick a random name" title="Random name" onClick={() => setDraft(randomName(draft))}><Dices /></Button>
              <Button type="submit" size="icon" aria-label="Save name" disabled={!draft.trim()}><Check /></Button>
            </div>
          </form>
          <ul className="mt-3 grid gap-1 text-sm">
            {sorted.length ? sorted.map(viewer => (
              <li key={viewer.id} className={`flex items-center gap-2 truncate ${viewer.away ? "text-muted-foreground" : ""}`}>
                <span className={`size-2 shrink-0 rounded-full ${viewer.away ? "bg-muted-foreground/40" : "bg-positive"}`} aria-hidden="true" />
                <span className="truncate">{viewer.name}{viewer.name === name ? " (you)" : ""}</span>
                {viewer.away ? <span className="shrink-0 text-xs">away</span> : null}
                {viewer.buffering ? <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-label="Buffering" /> : null}
                {viewer.typing ? <span className="shrink-0 text-xs text-muted-foreground">typing…</span> : null}
                {viewer.call ? (
                  <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground [&_svg]:size-3.5" title="In the video call">
                    {viewer.call.video ? <Video aria-label="Camera on" /> : <VideoOff aria-label="Camera off" />}
                    {viewer.call.audio ? null : <MicOff aria-label="Muted" />}
                  </span>
                ) : null}
              </li>
            )) : <li className="text-muted-foreground">Connecting…</li>}
          </ul>
          <label className="mt-3 flex cursor-pointer items-start gap-2 border-t pt-3 text-xs text-muted-foreground">
            <input type="checkbox" className="mt-0.5" checked={waitForMe} onChange={event => onWaitForMe(event.target.checked)} />
            <span>When my video falls behind while buffering, pause everyone until it catches up</span>
          </label>
        </div>
      ) : null}
    </div>
  );
}

/** Who's here, at a glance: buffering, typing, in the call or away. */
function People({ viewers, name }: { viewers: Viewer[]; name: string }) {
  const sorted = [...viewers].sort((a, b) => Number(Boolean(a.away)) - Number(Boolean(b.away)) || Number(b.name === name) - Number(a.name === name));
  return (
    <ul className="flex flex-wrap gap-1" aria-label="Who's here">
      {sorted.map(viewer => (
        <li key={viewer.id} title={viewer.away ? `${viewer.name} is away` : viewer.name}
          className={`flex max-w-full items-center gap-1.5 rounded-full py-0.5 pr-2 pl-0.5 text-xs ${viewer.away ? "bg-muted/50 text-muted-foreground" : "bg-muted"}`}>
          <span className={`flex size-5 shrink-0 items-center justify-center rounded-full text-[0.625rem] font-bold text-black ${viewer.away ? "opacity-50" : ""}`} style={{ background: nameColor(viewer.name) }} aria-hidden="true">
            {viewer.name.trim().charAt(0).toUpperCase()}
          </span>
          <span className="truncate">{viewer.name === name ? "You" : viewer.name}</span>
          {viewer.buffering ? <Loader2 className="size-3 shrink-0 animate-spin" aria-label="buffering" />
            : viewer.typing ? <span className="shrink-0 text-muted-foreground" aria-label="typing">…</span>
            : viewer.away ? <span className="shrink-0">away</span> : null}
          {viewer.call ? (viewer.call.audio ? <Video className="size-3 shrink-0 text-muted-foreground" aria-label="in the call" /> : <MicOff className="size-3 shrink-0 text-muted-foreground" aria-label="in the call, muted" />) : null}
        </li>
      ))}
    </ul>
  );
}

/** The next few videos beside the player, so nobody has to scroll to see what's coming. */
function UpNextPreview({ queue, onPlay }: { queue: QueueItem[]; onPlay(itemId: string): void }) {
  const next = queue.slice(0, 3);
  return (
    <div className="mt-2.5 border-t pt-2">
      <p className="text-xs font-medium text-muted-foreground">Up next{queue.length > next.length ? ` · ${queue.length}` : ""}</p>
      <ol className="mt-1 grid gap-0.5">
        {next.map(item => (
          <li key={item.id} className="flex min-w-0 items-center gap-2 rounded-md p-0.5 hover:bg-muted/60">
            <Thumbnail item={item} small />
            <span className="min-w-0 flex-1 truncate text-xs" title={item.title}>{displayTitle(item.title)}</span>
            <Button variant="ghost" size="icon-sm" className="size-8 shrink-0 pointer-coarse:size-10" aria-label={`Play ${displayTitle(item.title)} now`} onClick={() => onPlay(item.id)}><Play /></Button>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** A picture for a queued video: YouTube's own, or a frame the browser read from the file, with its length. */
function Thumbnail({ item, small = false }: { item: QueueItem; small?: boolean }) {
  const file = useFileFacts(item.source.kind === "file" ? item.source.url : null);
  const [brokenPoster, setBrokenPoster] = useState(false);
  const duration = item.duration ?? file.duration;
  const size = small ? "h-7 w-12" : "h-9 w-16";
  return (
    <span className="relative shrink-0">
      {item.source.kind === "youtube"
        ? <img src={`https://i.ytimg.com/vi/${item.source.videoId}/mqdefault.jpg`} alt="" className={`${size} rounded object-cover`} loading="lazy" />
        : item.source.kind === "jellyfin" && readSession()?.server === item.source.server && !brokenPoster
          ? <img src={posterUrl(item.source.server, item.source.itemId, 72)} alt="" className={`${size} rounded bg-muted object-cover`} loading="lazy" onError={() => setBrokenPoster(true)} />
        : file.thumbnail
          ? <img src={file.thumbnail} alt="" className={`${size} rounded object-cover`} />
          : <span className={`flex ${size} items-center justify-center rounded bg-muted text-[0.625rem] text-muted-foreground`}>VIDEO</span>}
      {duration && !small ? <span className="absolute right-0.5 bottom-0.5 rounded bg-black/80 px-1 text-[0.625rem] leading-tight font-medium tabular-nums text-white">{formatTime(duration)}</span> : null}
    </span>
  );
}

/** Asked once per device: the name the others see. A die suggests another made-up one. */
function NamePrompt({ name, others, onDone }: { name: string; others: string[]; onDone(name: string): void }) {
  const [draft, setDraft] = useState(name);
  const taken = others.some(other => other.toLowerCase() === draft.trim().toLowerCase());
  return (
    <div className="fixed inset-x-0 bottom-0 z-[75] p-3 sm:inset-x-auto sm:bottom-6 sm:left-1/2 sm:w-[24rem] sm:-translate-x-1/2 sm:p-0">
      <form role="dialog" aria-label="Your name" className="rounded-xl border bg-popover p-4 text-popover-foreground shadow-2xl"
        onSubmit={event => { event.preventDefault(); if (draft.trim()) onDone(draft); }}>
        <label htmlFor="watch-first-name" className="text-sm font-semibold">What should we call you?</label>
        <p className="mt-0.5 text-xs text-muted-foreground">Shown in the chat and the call. You can change it later under "watching".</p>
        <div className="mt-3 flex gap-1.5">
          <Input id="watch-first-name" value={draft} maxLength={32} autoComplete="nickname" enterKeyHint="done" className="h-10"
            onChange={event => setDraft(event.target.value)} onFocus={event => event.currentTarget.select()} />
          <Button type="button" variant="outline" size="icon" className="size-10 shrink-0" aria-label="Pick a random name" title="Random name" onClick={() => setDraft(randomName(draft))}><Dices /></Button>
        </div>
        {taken ? <p className="mt-1.5 text-xs text-muted-foreground">Someone here already uses that name.</p> : null}
        <Button type="submit" className="mt-3 h-10 w-full" disabled={!draft.trim()}>That's me</Button>
      </form>
    </div>
  );
}

function AddVideo({ onAdd, hasQueue }: { onAdd(links: string[], playNext: boolean): Promise<number>; hasQueue: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const canPaste = typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function";
  const add = async (playNext: boolean, value = text) => {
    const links = splitLinks(value);
    if (!links.length || busy) return;
    setBusy(true);
    const added = await onAdd(links, playNext);
    // Whatever did not go in stays in the field, to fix or retry.
    setText(added === links.length ? "" : value);
    setBusy(false);
  };
  /** Reads a copied link and queues it in one tap. Phones show their own "Paste" prompt first. */
  const paste = async () => {
    setHint(null);
    const copied = await navigator.clipboard.readText().catch(() => null);
    if (copied === null) { setHint("This browser didn't allow reading the clipboard. Paste into the field instead."); return; }
    const links = videoLinksIn(copied);
    if (!links.length) { setText(copied.trim()); setHint("The clipboard holds no video link."); return; }
    await add(false, links.join("\n"));
  };
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void add(false); };
  const typed = Boolean(text.trim());
  return (
    <form onSubmit={submit}>
      <div className="flex gap-1.5">
        <Input id="watch-link" aria-label="Add videos" value={text} onChange={event => { setText(event.target.value); setHint(null); }} placeholder="Add YouTube, playlist or video file links" autoComplete="off" spellCheck={false} enterKeyHint="go" className="h-10 sm:h-9" />
        {canPaste && !typed ? (
          <Button type="button" variant="outline" className="h-10 sm:h-9" disabled={busy} onClick={() => void paste()} aria-label="Paste a link from the clipboard"><ClipboardPaste /> <span className="max-sm:hidden">Paste</span></Button>
        ) : (
          <>
            {hasQueue ? (
              <Button type="button" variant="outline" className="h-10 sm:h-9" disabled={busy || !typed} onClick={() => void add(true)} aria-label="Add to play next" title="Play next instead of last">
                <ListPlus /> <span className="max-sm:hidden">Next</span>
              </Button>
            ) : null}
            <Button type="submit" className="h-10 sm:h-9" disabled={busy || !typed}>{busy ? "Adding…" : "Add"}</Button>
          </>
        )}
      </div>
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </form>
  );
}

/**
 * Up next. Drag a row by its handle to move it, with a mouse or a finger. A thumbs-up votes for a
 * video; more votes move it up, so the room plays what most people want next.
 */
function QueueList({ queue, name, onSend }: { queue: QueueItem[]; name: string; onSend(action: RoomAction): Promise<boolean> }) {
  const [all, setAll] = useState(false);
  const shown = all || queue.length <= QUEUE_PREVIEW + 1 ? queue : queue.slice(0, QUEUE_PREVIEW);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const [drag, setDrag] = useState<{ id: string; from: number; to: number; offset: number } | null>(null);
  const start = useRef(0);
  /** Where the middle of every other row was when the drag began, before rows moved aside. */
  const middles = useRef<number[]>([]);
  return (
    <>
    <ol className="mt-1.5 grid grid-cols-[minmax(0,1fr)] gap-1">
      {shown.map((item, index) => {
        const dragging = drag?.id === item.id;
        // Rows between the old and new place make room for the dragged one.
        const height = drag ? (rows.current.get(drag.id)?.offsetHeight ?? 0) + 4 : 0;
        const shift = !drag || dragging ? 0
          : drag.to > drag.from && index > drag.from && index <= drag.to ? -height
          : drag.to <= drag.from && index >= drag.to && index < drag.from ? height : 0;
        return (
          <QueueRow key={item.id} item={item} position={index + 1} first={index === 0} name={name}
            rowRef={element => { if (element) rows.current.set(item.id, element); else rows.current.delete(item.id); }}
            style={dragging ? { transform: `translateY(${drag.offset}px)`, zIndex: 10, position: "relative" } : shift ? { transform: `translateY(${shift}px)` } : undefined}
            dragging={dragging}
            onGrab={event => {
              event.currentTarget.setPointerCapture(event.pointerId);
              start.current = event.clientY;
              middles.current = shown.filter(entry => entry.id !== item.id).map(entry => {
                const box = rows.current.get(entry.id)?.getBoundingClientRect();
                return box ? box.top + box.height / 2 : 0;
              });
              setDrag({ id: item.id, from: index, to: index, offset: 0 });
            }}
            onDragMove={event => {
              if (!dragging) return;
              // The new place is how many of the other rows now sit above the finger.
              const to = middles.current.filter(middle => middle < event.clientY).length;
              setDrag({ id: item.id, from: index, to, offset: event.clientY - start.current });
            }}
            onDrop={() => {
              if (drag && dragging && drag.to !== drag.from) void onSend({ type: "move", itemId: item.id, to: drag.to });
              setDrag(null);
            }}
            onPlay={() => void onSend({ type: "playNow", itemId: item.id })}
            onUp={() => void onSend({ type: "moveUp", itemId: item.id })}
            onVote={() => void onSend({ type: "vote", itemId: item.id })}
            onRemove={() => void onSend({ type: "remove", itemId: item.id })} />
        );
      })}
    </ol>
    {queue.length > shown.length || all ? (
      queue.length > QUEUE_PREVIEW + 1 ? (
        <Button variant="ghost" size="sm" className="mt-1 w-full text-muted-foreground pointer-coarse:h-10" onClick={() => setAll(value => !value)}>
          {all ? "Show fewer" : `Show all ${queue.length}`}
        </Button>
      ) : null
    ) : null}
    </>
  );
}

type QueueRowProps = {
  item: QueueItem; position: number; first: boolean; name: string; dragging: boolean;
  rowRef(element: HTMLLIElement | null): void; style: React.CSSProperties | undefined;
  onGrab(event: React.PointerEvent<HTMLButtonElement>): void; onDragMove(event: React.PointerEvent<HTMLButtonElement>): void; onDrop(): void;
  onPlay(): void; onUp(): void; onVote(): void; onRemove(): void;
};

function QueueRow({ item, position, first, name, dragging, rowRef, style, onGrab, onDragMove, onDrop, onPlay, onUp, onVote, onRemove }: QueueRowProps) {
  const votes = item.votes ?? [];
  const voted = votes.includes(name);
  const title = displayTitle(item.title);
  // Fingers get 44-point buttons with room between them; a mouse gets the compact row.
  const action = "size-11 [@media(pointer:fine)]:size-8";
  return (
    <li ref={rowRef} style={style}
      className={`flex min-w-0 items-center gap-1.5 rounded-md border bg-background px-1 py-1 ${dragging ? "shadow-lg ring-2 ring-primary/40" : "transition-transform duration-150"}`}>
      <button type="button" aria-label={`Drag to move ${title}`} title="Drag to move"
        className="flex h-11 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground hover:bg-muted active:cursor-grabbing [@media(pointer:fine)]:h-8 [@media(pointer:fine)]:w-6 [&_svg]:size-4"
        onPointerDown={onGrab} onPointerMove={onDragMove} onPointerUp={onDrop} onPointerCancel={onDrop}
        onKeyDown={event => { if (event.key === "ArrowUp" && !first) { event.preventDefault(); onUp(); } }}>
        <GripVertical />
      </button>
      <Thumbnail item={item} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm" title={item.title}><span className="mr-1 text-xs tabular-nums text-muted-foreground">{position}</span>{title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {item.addedBy ?? ""}{item.addedBy && votes.length ? " · " : ""}{votes.length ? `${votes.length} want${votes.length === 1 ? "s" : ""} it next` : ""}
        </span>
      </span>
      <span className="flex shrink-0 gap-0.5 pointer-coarse:gap-1">
        <Button variant="ghost" size="icon-sm" className={`relative ${action} ${voted ? "text-primary" : ""}`} aria-pressed={voted}
          aria-label={voted ? `Take back your vote for ${title}` : `Vote to watch ${title} next`} title={voted ? "Take back your vote" : "Vote for this next"} onClick={onVote}>
          <ThumbsUp fill={voted ? "currentColor" : "none"} />
          {votes.length ? <span className="absolute top-0.5 right-0.5 min-w-3.5 rounded-full bg-primary px-0.5 text-[0.6rem] leading-3.5 font-semibold text-primary-foreground">{votes.length}</span> : null}
        </Button>
        <Button variant="ghost" size="icon-sm" className={action} aria-label={`Play ${title} now`} onClick={onPlay}><Play /></Button>
        <Button variant="ghost" size="icon-sm" className={`${action} max-sm:hidden`} aria-label={`Move ${title} up`} disabled={first} onClick={onUp}><ArrowUp /></Button>
        <Button variant="ghost" size="icon-sm" className={action} aria-label={`Remove ${title}`} onClick={onRemove}><Trash2 /></Button>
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
    return <Button variant="outline" size="sm" className="pointer-coarse:h-10" aria-label="Invite someone" onClick={() => void navigator.share({ title: "Watch Together", url: window.location.href }).catch(() => {})}><Share2 /> <span className="max-sm:hidden">Invite</span></Button>;
  }
  return <Button variant="outline" size="sm" className="pointer-coarse:h-10" aria-label="Copy room link" onClick={copy}>{copied ? <Check /> : <Link2 />} <span className="max-sm:hidden">{copied ? "Copied" : "Copy link"}</span></Button>;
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

/** Whether this viewer's buffering pauses the room for everyone. On unless turned off, per device. */
function useWaitForMe() {
  const [wait, setState] = useState(() => {
    try { return window.localStorage.getItem(WAIT_KEY) !== "off"; } catch { return true; }
  });
  const set = useCallback((value: boolean) => {
    try { window.localStorage.setItem(WAIT_KEY, value ? "on" : "off"); } catch { /* private mode */ }
    setState(value);
  }, []);
  return [wait, set] as const;
}

function useTheater() {
  const [theater, setState] = useState(() => {
    // Chat beside the video unless this device chose theater, so people can talk while they watch.
    try { return window.localStorage.getItem(LAYOUT_KEY) === "theater"; } catch { return false; }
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
  return <main className={`mx-auto min-h-dvh w-full bg-background pt-2 pb-6 text-foreground sm:px-4 sm:py-3 ${wide ? "max-w-[1800px]" : "max-w-7xl"}`}>{children}</main>;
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
  const source = props.item.source;
  const host = source.kind === "youtube" ? `YouTube ${source.videoId}` : source.kind === "jellyfin" ? `Jellyfin ${safeHost(source.server)}` : safeHost(source.url);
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

/** Whether the screen is phone-narrow (Tailwind's `max-sm`), following rotation. */
function usePhoneWidth() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 639.98px)");
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}
