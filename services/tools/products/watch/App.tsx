import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowUp, Check, Link2, Maximize, Pause, Play, SkipForward, Trash2, Volume2 } from "lucide-react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Input } from "../../platform/ui/components/ui/input.js";
import { positionAt, type QueueItem } from "./domain.js";
import { roomRequest, useRoom } from "./client.js";
import { Player, type PlayerHandle } from "./players.js";

const SYNC_INTERVAL_MS = 500;
/** A viewer this far from the room position seeks back into sync. */
const DRIFT_SECONDS = 1.5;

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
  const { room, gone, offline, notice, send, clockOffset } = useRoom(token);
  const player = useRef<PlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [joined, setJoined] = useState(false);
  const [volume, setVolume] = useState(1);
  const [clock, setClock] = useState({ time: 0, duration: 0 });
  const [scrub, setScrub] = useState<number | null>(null);
  const endedFor = useRef<string | null>(null);

  const state = room?.state;
  const current = state?.nowPlaying ?? null;
  const playback = state?.playback;
  const roomTime = useCallback(() => (playback ? positionAt(playback, Date.now() + clockOffset.current) : 0), [playback, clockOffset]);

  const finish = useCallback(() => {
    if (!current || endedFor.current === current.id) return;
    endedFor.current = current.id;
    void send({ type: "next", itemId: current.id });
  }, [current, send]);

  // Every viewer follows the room: same video, same play state, same position.
  useEffect(() => {
    if (!joined || !current || !playback) return;
    const sync = () => {
      const handle = player.current;
      if (!handle) return;
      const expected = roomTime();
      if (playback.playing && !handle.isPlaying()) handle.play();
      if (!playback.playing && handle.isPlaying()) handle.pause();
      const actual = handle.time();
      if (actual !== undefined && Math.abs(actual - expected) > DRIFT_SECONDS) handle.seek(expected);
      const duration = handle.duration() ?? 0;
      // A viewer whose tab slept past the end still moves the room on.
      if (playback.playing && duration > 0 && expected > duration + 3) finish();
      setClock({ time: Math.min(actual ?? expected, duration || Infinity), duration });
    };
    sync();
    const timer = setInterval(sync, SYNC_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [joined, current, playback, roomTime, finish]);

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

  const shownTime = scrub ?? (joined ? clock.time : roomTime());
  const togglePlay = () => void send(playback.playing ? { type: "pause", position: roomTime() } : { type: "play", position: roomTime() });
  const commitScrub = () => {
    if (scrub === null) return;
    void send({ type: "seek", position: scrub });
    setScrub(null);
  };

  return (
    <Shell>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Watch Together</h1>
          <p className="text-[0.8125rem] text-muted-foreground">Everyone with this link sees the same queue and the same video.{offline ? " Reconnecting…" : ""}</p>
        </div>
        <CopyLink />
      </header>

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-label="Player" className="min-w-0">
          <div ref={stage} className="relative aspect-video overflow-hidden rounded-lg border bg-black">
            {current ? (
              <>
                <Player key={current.id} ref={player} item={current} volume={volume} onEnded={finish} />
                {/* Blocks clicks on the embed, so nobody leaves sync by using its own controls. */}
                <button type="button" aria-label={playback.playing ? "Pause for everyone" : "Play for everyone"} className="absolute inset-0 cursor-pointer" onClick={joined ? togglePlay : () => setJoined(true)} />
                {!joined ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/60">
                    <span className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">Click to join playback</span>
                  </div>
                ) : null}
              </>
            ) : (
              <div className="flex size-full items-center justify-center p-6 text-center text-sm text-white/70">Add a video link to start watching.</div>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="outline" size="icon" aria-label={playback.playing ? "Pause for everyone" : "Play for everyone"} disabled={!current} onClick={joined ? togglePlay : () => { setJoined(true); if (!playback.playing) togglePlay(); }}>
              {playback.playing ? <Pause /> : <Play />}
            </Button>
            <Button variant="outline" size="icon" aria-label="Skip to the next video" disabled={!current} onClick={() => current && void send({ type: "next", itemId: current.id })}>
              <SkipForward />
            </Button>
            <span className="w-24 text-xs tabular-nums text-muted-foreground">{formatTime(shownTime)} / {clock.duration ? formatTime(clock.duration) : "--:--"}</span>
            <input
              type="range"
              aria-label="Position"
              className="min-w-32 flex-1 accent-primary"
              min={0}
              max={Math.max(clock.duration, shownTime, 1)}
              step={1}
              value={shownTime}
              disabled={!current || !clock.duration}
              onChange={event => setScrub(Number(event.target.value))}
              onPointerUp={commitScrub}
              onKeyUp={commitScrub}
            />
            <label className="flex items-center gap-1.5 text-muted-foreground">
              <Volume2 className="size-4" aria-hidden="true" />
              <span className="sr-only">Volume on this device</span>
              <input type="range" className="w-20 accent-primary" min={0} max={1} step={0.05} value={volume} onChange={event => setVolume(Number(event.target.value))} />
            </label>
            <Button variant="ghost" size="icon" aria-label="Full screen" disabled={!current} onClick={() => void stage.current?.requestFullscreen?.()}>
              <Maximize />
            </Button>
          </div>
          {current ? <p className="mt-2 truncate text-sm font-medium" title={current.title}>Now playing: {current.title}</p> : null}
        </section>

        <aside aria-label="Queue" className="rounded-lg border p-3">
          <AddVideo onAdd={url => send({ type: "add", url })} />
          {notice ? <p role="alert" className="mt-2 text-sm text-destructive">{notice}</p> : null}
          <h2 className="mt-4 text-sm font-semibold">Up next <span className="font-normal text-muted-foreground">· {state.queue.length}</span></h2>
          {state.queue.length ? (
            <ol className="mt-2 grid gap-1.5">
              {state.queue.map((item, index) => (
                <QueueRow key={item.id} item={item} first={index === 0}
                  onPlay={() => void send({ type: "playNow", itemId: item.id })}
                  onUp={() => void send({ type: "moveUp", itemId: item.id })}
                  onRemove={() => void send({ type: "remove", itemId: item.id })} />
              ))}
            </ol>
          ) : <p className="mt-2 text-sm text-muted-foreground">Nothing queued yet.</p>}
          {current ? (
            <Button variant="destructive-subtle" size="sm" className="mt-4" onClick={() => void send({ type: "remove", itemId: current.id })}>
              <Trash2 /> Remove current video
            </Button>
          ) : null}
        </aside>
      </div>
    </Shell>
  );
}

function AddVideo({ onAdd }: { onAdd(url: string): Promise<boolean> }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true);
    if (await onAdd(url)) setUrl("");
    setBusy(false);
  };
  return (
    <form onSubmit={submit}>
      <label htmlFor="watch-link" className="text-sm font-semibold">Add a video</label>
      <div className="mt-1.5 flex gap-2">
        <Input id="watch-link" value={url} onChange={event => setUrl(event.target.value)} placeholder="YouTube or .mp4 link" autoComplete="off" spellCheck={false} />
        <Button type="submit" disabled={busy || !url.trim()}>{busy ? "Adding…" : "Add"}</Button>
      </div>
    </form>
  );
}

function QueueRow({ item, first, onPlay, onUp, onRemove }: { item: QueueItem; first: boolean; onPlay(): void; onUp(): void; onRemove(): void }) {
  return (
    <li className="flex items-center gap-2 rounded-md border px-2 py-1.5">
      {item.source.kind === "youtube"
        ? <img src={`https://i.ytimg.com/vi/${item.source.videoId}/mqdefault.jpg`} alt="" className="h-9 w-16 shrink-0 rounded object-cover" />
        : <span className="flex h-9 w-16 shrink-0 items-center justify-center rounded bg-muted text-[0.625rem] text-muted-foreground">FILE</span>}
      <span className="min-w-0 flex-1 truncate text-sm" title={item.title}>{item.title}</span>
      <Button variant="ghost" size="icon-sm" aria-label={`Play ${item.title} now`} onClick={onPlay}><Play /></Button>
      <Button variant="ghost" size="icon-sm" aria-label={`Move ${item.title} up`} disabled={first} onClick={onUp}><ArrowUp /></Button>
      <Button variant="ghost" size="icon-sm" aria-label={`Remove ${item.title}`} onClick={onRemove}><Trash2 /></Button>
    </li>
  );
}

function CopyLink() {
  const [copied, setCopied] = useState(false);
  return (
    <Button variant="outline" onClick={() => {
      void navigator.clipboard?.writeText(window.location.href).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      });
    }}>
      {copied ? <Check /> : <Link2 />} {copied ? "Link copied" : "Copy room link"}
    </Button>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return <main className="mx-auto min-h-dvh w-full max-w-6xl bg-background p-4 text-foreground sm:p-6">{children}</main>;
}

export function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
