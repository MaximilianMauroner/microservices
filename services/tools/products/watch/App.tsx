import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type * as React from "react";
import { ArrowUp, Check, Columns2, Link2, ListPlus, Maximize, MessageSquare, Minimize, Pause, Pencil, Play, RectangleHorizontal, Send, Share2, SkipForward, Trash2, Users, Volume2, VolumeX } from "lucide-react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Input } from "../../platform/ui/components/ui/input.js";
import { formatTime, positionAt, splitLinks, type QueueItem, type RoomEvent } from "./domain.js";
import { roomRequest, useLocalVolume, usePresence, useRoom, useViewerName, type ChatMessage, type Viewer } from "./client.js";
import { Player, type PlayerHandle, type PlayerProblem } from "./players.js";

const SYNC_INTERVAL_MS = 500;
/** Beyond this drift a viewer jumps back into sync. Below it, a small speed change closes the gap. */
const DRIFT_SECONDS = 6;
/** Drift that is not worth correcting. */
const IN_SYNC_SECONDS = 0.35;
const YOUTUBE_DRIFT_SECONDS = 2.5;
/** After a correction the player gets this long to settle before the next one. */
const SEEK_GRACE_MS = 4000;
const SEEK_STEP_SECONDS = 10;
const LAYOUT_KEY = "watch-together:layout";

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
  usePresence(token, name);
  const player = useRef<PlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [joined, setJoined] = useState(false);
  const [volume, setVolume] = useLocalVolume();
  const [muted, setMuted] = useState(false);
  const [theater, setTheater] = useTheater();
  const [clock, setClock] = useState({ time: 0, duration: 0 });
  const [scrub, setScrub] = useState<number | null>(null);
  const [startsIn, setStartsIn] = useState(0);
  const [problem, setProblem] = useState<{ itemId: string; kind: PlayerProblem } | null>(null);
  /** The embed needs a tap inside itself, so the layer that normally covers it steps aside. */
  const [embedTap, setEmbedTap] = useState(false);
  const [fullscreenChat, setFullscreenChat] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [chrome, setChrome] = useState(true);
  const [flash, setFlash] = useState<{ text: string; side: "left" | "right" | "center"; key: number } | null>(null);
  const chromeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tap = useRef<{ at: number; zone: "left" | "middle" | "right"; seeking: boolean; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const hold = useRef<{ timer?: ReturnType<typeof setTimeout>; active: boolean; suppressClick: boolean }>({ active: false, suppressClick: false });
  const endedFor = useRef<string | null>(null);
  const lastSeek = useRef(0);

  const state = room?.state;
  const current = state?.nowPlaying ?? null;
  const playback = state?.playback;
  const roomTime = useCallback(() => (playback ? positionAt(playback, Date.now() + clockOffset.current) : 0), [playback, clockOffset]);

  const finish = useCallback(() => {
    if (!current || endedFor.current === current.id) return;
    endedFor.current = current.id;
    void send({ type: "next", itemId: current.id, ended: true });
  }, [current, send]);

  // Every viewer follows the room: same video, same play state, same position.
  useEffect(() => {
    if (!current || !playback) return;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      const handle = player.current;
      if (!handle) return;
      const expected = roomTime();
      const duration = handle.duration() ?? 0;
      const serverNow = Date.now() + clockOffset.current;
      // During the lead-in every player waits at the start position and fills its buffer.
      const leadIn = playback.playing && serverNow < playback.updatedAt;
      if (joined) {
        const actual = handle.time();
        if (leadIn || !playback.playing) {
          if (handle.isPlaying()) handle.pause();
          handle.setRate(1);
          if (actual !== undefined && !handle.buffering() && Math.abs(actual - expected) > IN_SYNC_SECONDS && Date.now() - lastSeek.current > 1000) {
            lastSeek.current = Date.now();
            handle.seek(expected);
          }
        } else {
          if (!handle.isPlaying()) handle.play();
          else if (embedTap) setEmbedTap(false);
          const drift = actual === undefined ? 0 : expected - actual;
          const settled = Date.now() - lastSeek.current > SEEK_GRACE_MS && !handle.buffering();
          const base = playback.rate ?? 1;
          // YouTube re-buffers on speed changes, so it seeks sooner and never nudges.
          const limit = handle.smoothRate ? DRIFT_SECONDS : YOUTUBE_DRIFT_SECONDS;
          if (settled && Math.abs(drift) > limit) {
            lastSeek.current = Date.now();
            handle.setRate(base);
            handle.seek(duration ? Math.min(expected, duration) : expected);
          } else if (handle.buffering() || !handle.smoothRate) {
            handle.setRate(base);
          } else {
            // Catch up or ease back gently, so the buffer is never thrown away by a jump.
            const nudge = Math.abs(drift) <= IN_SYNC_SECONDS ? 1 : drift > 0 ? 1.25 : 0.75;
            handle.setRate(Math.min(2, Math.max(0.25, base * nudge)));
          }
          // A viewer whose tab slept past the end still moves the room on.
          if (duration > 0 && expected > duration + 3) finish();
        }
      }
      if (leadIn) {
        clearTimeout(startTimer);
        startTimer = setTimeout(sync, Math.max(0, playback.updatedAt - serverNow) + 10);
      }
      const actual = joined ? handle.time() : undefined;
      setClock({ time: Math.min(actual ?? expected, duration || Infinity), duration });
      setStartsIn(leadIn ? Math.ceil((playback.updatedAt - serverNow) / 1000) : 0);
    };
    sync();
    const timer = setInterval(sync, SYNC_INTERVAL_MS);
    return () => { clearInterval(timer); clearTimeout(startTimer); };
  }, [joined, current, playback, roomTime, finish, clockOffset, embedTap]);

  // Seeks and play changes from others apply at once, not after the grace period.
  useEffect(() => { lastSeek.current = 0; }, [playback?.updatedAt, playback?.playing, playback?.position]);

  useEffect(() => {
    document.title = current ? `${playback?.playing ? "▶" : "❚❚"} ${current.title} · Watch Together` : "Watch Together";
  }, [current, playback?.playing]);

  const join = useCallback(() => {
    player.current?.prime();
    setJoined(true);
  }, []);
  const togglePlay = useCallback(() => {
    if (!playback || !current) return;
    if (!joined) join();
    void send(playback.playing ? { type: "pause", position: roomTime() } : { type: "play", position: roomTime() });
  }, [playback, current, send, roomTime, joined, join]);
  const seekBy = useCallback((delta: number) => {
    if (!current) return;
    const duration = clock.duration || Infinity;
    void send({ type: "seek", position: Math.max(0, Math.min(roomTime() + delta, duration - 1)) });
  }, [current, clock.duration, roomTime, send]);
  const fullscreen = useCallback(() => {
    if (document.fullscreenElement) { void document.exitFullscreen(); return; }
    if (stage.current?.requestFullscreen) { void stage.current.requestFullscreen().catch(() => player.current?.nativeFullscreen()); return; }
    player.current?.nativeFullscreen();
  }, []);
  const skip = useCallback(() => { if (current) void send({ type: "next", itemId: current.id }); }, [current, send]);

  useEffect(() => { player.current?.setVolume(muted ? 0 : volume); }, [volume, muted, current]);

  useEffect(() => {
    const change = () => setIsFullscreen(document.fullscreenElement === stage.current && stage.current !== null);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);

  /** Shows the fullscreen controls and hides them again after a quiet moment. */
  const showChrome = useCallback(() => {
    setChrome(true);
    clearTimeout(chromeTimer.current);
    chromeTimer.current = setTimeout(() => setChrome(false), 3000);
  }, []);

  const showFlash = useCallback((text: string, side: "left" | "right" | "center") => {
    setFlash({ text, side, key: Date.now() });
    setTimeout(() => setFlash(value => (value && Date.now() - value.key >= 650 ? null : value)), 700);
  }, []);

  const setRoomRate = useCallback((rate: number) => {
    if (current) void send({ type: "rate", rate, position: roomTime() });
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
   * One tap or click joins. After that, a double tap on the left or right third jumps 10 s, a
   * double tap in the middle toggles fullscreen, and a single mouse click toggles play. A single
   * touch only shows the controls, so scrolling on a phone never pauses everyone.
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
      timer: setTimeout(() => {
        tap.current = null;
        if (pointer === "mouse") togglePlay();
        else showChrome();
      }, 320),
    };
  }, [joined, join, togglePlay, fullscreen, seekBy, showFlash, showChrome]);

  useShortcuts({
    " ": togglePlay, k: togglePlay,
    ArrowLeft: () => seekBy(-SEEK_STEP_SECONDS), j: () => seekBy(-SEEK_STEP_SECONDS),
    ArrowRight: () => seekBy(SEEK_STEP_SECONDS), l: () => seekBy(SEEK_STEP_SECONDS),
    n: skip, f: fullscreen, m: () => setMuted(value => !value), t: () => setTheater(!theater),
    c: () => setFullscreenChat(value => !value),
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
    void send({ type: "seek", position: scrub });
    setScrub(null);
  };
  const playLabel = playback.playing ? "Pause for everyone" : "Play for everyone";
  const touchButton = "size-11 sm:size-9";

  const controlsBar = (
    <>
      <input
          type="range"
          aria-label="Position"
          className="mt-3 h-6 w-full accent-primary disabled:opacity-40"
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
          <Button variant="outline" size="icon" className={touchButton} aria-label={playLabel} disabled={!current} onClick={togglePlay}>
            {playback.playing ? <Pause /> : <Play />}
          </Button>
          <Button variant="outline" size="icon" className={touchButton} aria-label="Skip to the next video" disabled={!current} onClick={skip}>
            <SkipForward />
          </Button>
          <span className="text-xs tabular-nums text-muted-foreground">{formatTime(shownTime)} / {clock.duration ? formatTime(clock.duration) : "--:--"}</span>
          <span className="flex-1" />
          <Button variant="ghost" size="icon" className={touchButton} aria-label={muted ? "Unmute on this device" : "Mute on this device"} onClick={() => setMuted(value => !value)}>
            {muted || volume === 0 ? <VolumeX /> : <Volume2 />}
          </Button>
          {/* Phones and tablets set volume with their buttons; iOS ignores a page volume. */}
          <input type="range" aria-label="Volume on this device" className="hidden w-24 accent-primary [@media(pointer:fine)]:block" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={event => { setMuted(false); setVolume(Number(event.target.value)); }} />
          <Button variant="ghost" size="icon" className={`${touchButton} hidden md:inline-flex`} aria-label={theater ? "Show the queue beside the video" : "Theater mode"} aria-pressed={theater} onClick={() => setTheater(!theater)}>
            {theater ? <Columns2 /> : <RectangleHorizontal />}
          </Button>
          {isFullscreen ? (
            <Button variant="ghost" size="icon" className={touchButton} aria-label={fullscreenChat ? "Hide chat" : "Show chat"} aria-pressed={fullscreenChat} onClick={() => setFullscreenChat(value => !value)}>
              <MessageSquare />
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
        className={`relative mx-auto w-full overflow-hidden bg-black ${isFullscreen ? "h-full" : `aspect-video sm:rounded-lg ${theater ? "max-w-[calc((100dvh-12rem)*16/9)]" : ""}`}`}
        onPointerMove={showChrome}
      >
        {current ? (
          <>
            <Player key={current.id} ref={player} item={current} volume={muted ? 0 : volume} onEnded={finish}
              onProblem={kind => {
                if (kind === "blocked") setJoined(false);
                else if (kind === "needs-tap") setEmbedTap(true);
                else setProblem({ itemId: current.id, kind });
              }} />
            {/* Blocks the embed's own controls, so nobody leaves sync by using them. A mouse click toggles play; a tap does not, so scrolling on a phone never pauses everyone. */}
            <button
              type="button"
              aria-label={joined ? playLabel : "Join playback"}
              className={`absolute inset-0 cursor-pointer touch-manipulation select-none [-webkit-touch-callout:none] ${embedTap && joined ? "pointer-events-none" : ""}`}
              onClick={stageClick}
              onPointerDown={startHold}
              onPointerUp={endHold}
              onPointerCancel={endHold}
              onPointerLeave={endHold}
              onContextMenu={event => event.preventDefault()}
            />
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
            {isFullscreen && fullscreenChat ? (
              <div className="absolute top-3 right-3 bottom-28 z-10 flex w-80 max-w-[45%]">
                <Chat messages={room.messages} name={name} offset={clockOffset.current} onSay={say} overlay />
              </div>
            ) : null}
            {isFullscreen ? (
              <div className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent px-4 pt-10 pb-4 text-white transition-opacity duration-300 ${chrome ? "opacity-100" : "pointer-events-none opacity-0"}`}>
                {controlsBar}
              </div>
            ) : null}
            {problem?.itemId === current.id ? (
              <div className="pointer-events-none absolute inset-x-3 top-3 rounded-md bg-black/80 px-3 py-2 text-center text-xs text-white">
                This device cannot show this video's picture. It is probably encoded as AV1 or VP9; an H.264 .mp4 plays everywhere.
              </div>
            ) : null}
            {joined && startsIn > 0 ? (
              <div className="pointer-events-none absolute right-3 bottom-3 rounded-md bg-black/70 px-2.5 py-1 text-xs text-white">Buffering · starts in {startsIn}</div>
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
      </div>

      <div className={`mx-auto px-3 sm:px-0 ${theater ? "max-w-[calc((100dvh-12rem)*16/9)]" : ""}`}>
        {isFullscreen ? null : controlsBar}
        {current ? (
          <div className="mt-2 min-w-0">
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
      <h2 className="mt-4 text-sm font-semibold">Up next <span className="font-normal text-muted-foreground">· {state.queue.length}</span></h2>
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
        Shortcuts: Space play/pause · ← → 10 s · N next · F full screen · M mute · T theater · C chat in full screen · Double-click the sides to jump · Hold for 2×
      </p>
    </Shell>
  );
}

/** The chat panel. `overlay` draws it see-through over the fullscreen video. */
function Chat({ messages, name, offset, onSay, overlay = false }: { messages: ChatMessage[]; name: string; offset: number; onSay(text: string): Promise<boolean>; overlay?: boolean }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  const lastId = messages.at(-1)?.id;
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
        {messages.length ? messages.map(message => (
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
    </section>
  );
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

/** Keyboard shortcuts that stay out of the way while typing. */
function useShortcuts(bindings: Record<string, () => void>) {
  const latest = useRef(bindings);
  useEffect(() => { latest.current = bindings; });
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (event.key === " " && target?.closest("button, a")) return;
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
