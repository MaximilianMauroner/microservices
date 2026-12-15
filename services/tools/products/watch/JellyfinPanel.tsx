import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ChevronRight, ListPlus, Loader2, LogOut, Plus, Search } from "lucide-react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Input } from "../../platform/ui/components/ui/input.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../platform/ui/components/ui/dialog.js";
import { jellyfinServer } from "./jellyfin-servers.js";
import { formatTime } from "./domain.js";
import {
  continueWatching, preferredServer, saveServer, finishQuickConnect, isPlayable, isSeries, itemPoster, itemSeconds, itemTitle, JellyfinError,
  queueEntry, quickConnectEnabled, recentlyAdded, searchLibrary, seriesEpisodes, signInWithPassword, signOut, startQuickConnect,
  CONVERSION_RATES, setConversionRate, useConversionRate, useJellyfinSession, type JellyfinItem, type JellyfinSession,
} from "./jellyfin.js";

export type QueueEntry = { url: string; title?: string; duration?: number };
type AddEntries = (entries: QueueEntry[], playNext: boolean) => Promise<number>;

const QUICK_CONNECT_POLL_MS = 2000;
const SEARCH_DELAY_MS = 300;
const serverHost = (server: string) => { try { return new URL(server).host; } catch { return server; } };
const message = (error: unknown) => error instanceof JellyfinError ? error.message : "Something went wrong. Try again.";

/** Signs this device in to Jellyfin, then browses the library to queue videos for the room. */
export function JellyfinPanel({ open, onOpenChange, onAdd, hasQueue }: { open: boolean; onOpenChange(open: boolean): void; onAdd: AddEntries; hasQueue: boolean }) {
  const session = useJellyfinSession();
  const rate = useConversionRate();
  const [server, setServer] = useState(preferredServer);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(42rem,calc(100dvh-2rem))] flex-col gap-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Jellyfin</DialogTitle>
          <DialogDescription>
            {session ? `Signed in as ${session.userName} on ${serverHost(session.server)}. Anything you add plays for everyone who is signed in to Jellyfin.` : `Choose a server you trust. Everyone signs in with their own account.`}
          </DialogDescription>
        </DialogHeader>
        <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm">
          <span>Conversion quality<span className="block text-xs text-muted-foreground">On this device only. Originals keep their quality.</span></span>
          <select className="h-10 rounded-md border bg-background px-2 sm:h-9" aria-label="Conversion quality" value={rate}
            onChange={event => setConversionRate(event.target.value)}>
            {CONVERSION_RATES.map(value => <option key={value} value={value}>{value} Mbps</option>)}
          </select>
        </label>
        {open ? (session ? <Library session={session} onAdd={onAdd} hasQueue={hasQueue} /> : <ServerSignIn server={server} onChange={setServer} />) : null}
      </DialogContent>
    </Dialog>
  );
}

function ServerSignIn({ server, onChange }: { server: string; onChange(server: string): void }) {
  const [address, setAddress] = useState(server);
  const next = jellyfinServer(address);
  const editing = address !== server;
  return (
    <>
      <form className="grid gap-1.5" onSubmit={event => {
        event.preventDefault();
        if (!next) return;
        saveServer(next);
        setAddress(next);
        onChange(next);
      }}>
        <label htmlFor="jellyfin-server" className="text-sm font-medium">Jellyfin server URL</label>
        <div className="flex gap-2">
          <Input id="jellyfin-server" type="url" required autoComplete="off" autoCapitalize="none" spellCheck={false}
            value={address} onChange={event => setAddress(event.target.value)} placeholder="https://media.example.com" />
          {editing ? <Button type="submit" disabled={!next}>Use server</Button> : null}
        </div>
        {editing && !next ? <p role="alert" className="text-xs text-destructive">Enter an HTTPS server URL without credentials, query or fragment.</p> : null}
      </form>
      {!editing ? <SignIn key={server} server={server} /> : null}
    </>
  );
}

function SignIn({ server }: { server: string }) {
  const [quick, setQuick] = useState<{ code: string; secret: string } | null>(null);
  const [quickAvailable, setQuickAvailable] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => { void quickConnectEnabled(server).then(setQuickAvailable); }, [server]);

  // Waits for the code to be approved in another Jellyfin app. Signing in closes this view by itself.
  useEffect(() => {
    if (!quick) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      finishQuickConnect(server, quick.secret, controller.signal).catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        // An expired code answers 404; ask for a new one.
        setQuick(null);
        setError(failure instanceof JellyfinError && failure.status === 404 ? "That code expired. Get a new one." : message(failure));
      });
    }, QUICK_CONNECT_POLL_MS);
    return () => { clearInterval(timer); controller.abort(); };
  }, [quick, server]);

  const begin = async () => {
    setError(null);
    setBusy(true);
    try { setQuick(await startQuickConnect(server)); } catch (failure) { setError(message(failure)); }
    setBusy(false);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!user.trim() || busy) return;
    setError(null);
    setBusy(true);
    try { await signInWithPassword(server, user.trim(), password); } catch (failure) { setError(message(failure)); setBusy(false); }
  };

  return (
    <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
      {quickAvailable !== false ? (
        <section className="rounded-lg border p-3">
          <h3 className="text-sm font-semibold">Quick Connect</h3>
          {quick ? (
            <>
              <p className="mt-1 text-xs text-muted-foreground">In a Jellyfin app where you're already signed in, open your profile, choose Quick Connect and enter:</p>
              <p className="mt-3 text-center font-mono text-3xl font-semibold tracking-[0.3em] tabular-nums" aria-live="polite">{quick.code}</p>
              <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Waiting for you to approve it…</p>
            </>
          ) : (
            <>
              <p className="mt-1 text-xs text-muted-foreground">No password to type: you get a code and approve it in Jellyfin on your phone or TV.</p>
              <Button type="button" className="mt-2.5 h-10 w-full sm:h-9" disabled={busy || quickAvailable === null} onClick={() => void begin()}>Get a code</Button>
            </>
          )}
        </section>
      ) : null}
      <form className="rounded-lg border p-3" onSubmit={event => void submit(event)}>
        <h3 className="text-sm font-semibold">{quickAvailable === false ? "Sign in" : "Or sign in with your password"}</h3>
        <div className="mt-2 grid gap-1.5">
          <Input aria-label="Jellyfin user name" placeholder="User name" value={user} onChange={event => setUser(event.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} className="h-10 sm:h-9" />
          <Input aria-label="Jellyfin password" placeholder="Password" type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" className="h-10 sm:h-9" />
        </div>
        <Button type="submit" variant="outline" className="mt-2.5 h-10 w-full sm:h-9" disabled={busy || !user.trim()}>{busy && !quick ? "Signing in…" : "Sign in"}</Button>
        <p className="mt-2 text-[0.6875rem] text-muted-foreground">Your password goes straight to Jellyfin. This device keeps only the sign-in Jellyfin gives back.</p>
      </form>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

type Shelf = { title: string; items: JellyfinItem[] };

function Library({ session, onAdd, hasQueue }: { session: JellyfinSession; onAdd: AddEntries; hasQueue: boolean }) {
  const [term, setTerm] = useState("");
  const [shelves, setShelves] = useState<Shelf[] | null>(null);
  const [series, setSeries] = useState<{ item: JellyfinItem; episodes: JellyfinItem[] | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const statusTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Empty search: what you were watching and what's new. Otherwise the search, after a short pause in typing.
  useEffect(() => {
    const controller = new AbortController();
    const query = term.trim();
    setError(null);
    const load = async () => {
      if (!query) {
        const [resume, latest] = await Promise.all([continueWatching(session, controller.signal), recentlyAdded(session, controller.signal)]);
        return [{ title: "Continue watching", items: resume }, { title: "Recently added", items: latest }].filter(shelf => shelf.items.length);
      }
      return [{ title: "Results", items: await searchLibrary(session, query, controller.signal) }];
    };
    const timer = setTimeout(() => {
      setShelves(null);
      load().then(setShelves).catch((failure: unknown) => { if (!controller.signal.aborted) { setError(message(failure)); setShelves([]); } });
    }, query ? SEARCH_DELAY_MS : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [term, session]);

  useEffect(() => () => clearTimeout(statusTimer.current), []);

  const openSeries = (item: JellyfinItem) => {
    setSeries({ item, episodes: null });
    seriesEpisodes(session, item.Id).then(episodes => setSeries(current => current?.item.Id === item.Id ? { item, episodes } : current))
      .catch((failure: unknown) => { setError(message(failure)); setSeries(null); });
  };
  const add = async (items: JellyfinItem[], playNext: boolean) => {
    if (busy || !items.length) return;
    setBusy(true);
    const added = await onAdd(items.map(item => queueEntry(session, item)), playNext);
    setBusy(false);
    setStatus(added === 0 ? null : added === 1 ? `Added ${itemTitle(items[0]!)}` : `Added ${added} videos`);
    clearTimeout(statusTimer.current);
    statusTimer.current = setTimeout(() => setStatus(null), 4000);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex gap-1.5">
        {series ? (
          <Button type="button" variant="outline" className="h-10 sm:h-9" onClick={() => setSeries(null)}><ArrowLeft /> Back</Button>
        ) : (
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="Search Jellyfin" placeholder="Search films and shows" value={term} onChange={event => setTerm(event.target.value)} autoComplete="off" spellCheck={false} enterKeyHint="search" className="h-10 pl-8 sm:h-9" />
          </div>
        )}
        <Button type="button" variant="ghost" className="h-10 sm:h-9" onClick={() => void signOut(session)} aria-label="Sign out of Jellyfin on this device" title="Sign out on this device"><LogOut /></Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={busy}>
        {series ? (
          <SeriesEpisodes session={session} series={series.item} episodes={series.episodes} hasQueue={hasQueue} busy={busy} onAdd={add} />
        ) : shelves === null ? (
          <p className="flex items-center gap-1.5 py-6 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading…</p>
        ) : shelves.every(shelf => !shelf.items.length) ? (
          <p className="py-6 text-sm text-muted-foreground">{term.trim() ? "Nothing found." : "Search for a film or show."}</p>
        ) : shelves.map(shelf => (
          <section key={shelf.title} className="mb-3">
            <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">{shelf.title}</h3>
            <ul className="grid gap-0.5">
              {shelf.items.map(item => <ItemRow key={item.Id} session={session} item={item} hasQueue={hasQueue} busy={busy} onAdd={add} onOpen={openSeries} />)}
            </ul>
          </section>
        ))}
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {status ? <p role="status" className="truncate text-xs text-muted-foreground">{status}</p> : null}
    </div>
  );
}

function SeriesEpisodes({ session, series, episodes, hasQueue, busy, onAdd }: { session: JellyfinSession; series: JellyfinItem; episodes: JellyfinItem[] | null; hasQueue: boolean; busy: boolean; onAdd(items: JellyfinItem[], playNext: boolean): Promise<void> }) {
  if (!episodes) return <p className="flex items-center gap-1.5 py-6 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading episodes…</p>;
  const playable = episodes.filter(isPlayable);
  const unwatched = playable.filter(item => !item.UserData?.Played);
  const seasons = [...new Map(playable.map(item => [item.ParentIndexNumber ?? 0, item.SeasonName ?? `Season ${item.ParentIndexNumber ?? "?"}`])).entries()];
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="min-w-0 truncate text-sm font-semibold">{series.Name}</h3>
        {unwatched.length > 1 ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void onAdd(unwatched, false)}><Plus /> Add {unwatched.length} unwatched</Button> : null}
      </div>
      {seasons.map(([season, name]) => (
        <section key={season} className="mb-3">
          <h4 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">{name}</h4>
          <ul className="grid gap-0.5">
            {playable.filter(item => (item.ParentIndexNumber ?? 0) === season).map(item => <ItemRow key={item.Id} session={session} item={item} hasQueue={hasQueue} busy={busy} onAdd={onAdd} episode />)}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ItemRow({ session, item, hasQueue, busy, onAdd, onOpen, episode = false }: { session: JellyfinSession; item: JellyfinItem; hasQueue: boolean; busy: boolean; onAdd(items: JellyfinItem[], playNext: boolean): Promise<void>; onOpen?(item: JellyfinItem): void; episode?: boolean }) {
  const [broken, setBroken] = useState(false);
  const poster = broken ? null : itemPoster(session.server, item, 96);
  const seconds = itemSeconds(item);
  const watched = item.UserData?.Played ? "watched" : item.UserData?.PlayedPercentage ? `${Math.round(item.UserData.PlayedPercentage)}% watched` : null;
  const title = episode ? `${item.IndexNumber !== undefined ? `${item.IndexNumber}. ` : ""}${item.Name ?? "Untitled"}` : itemTitle(item);
  const detail = [isSeries(item) ? "Series" : seconds ? formatTime(seconds) : null, watched].filter(Boolean).join(" · ");
  const series = isSeries(item) && onOpen;
  return (
    <li className="flex min-w-0 items-center gap-2 rounded-md p-1 hover:bg-muted/60">
      {poster ? <img src={poster} alt="" loading="lazy" onError={() => setBroken(true)} className="h-12 w-8 shrink-0 rounded object-cover" />
        : <span className="flex h-12 w-8 shrink-0 items-center justify-center rounded bg-muted text-[0.5rem] text-muted-foreground">JF</span>}
      <button type="button" className="min-w-0 flex-1 text-left disabled:cursor-default" disabled={!series} onClick={() => series && onOpen(item)}>
        <span className="block truncate text-sm" title={title}>{title}</span>
        {detail ? <span className="block truncate text-xs text-muted-foreground">{detail}</span> : null}
      </button>
      {series ? (
        <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0" aria-label={`Episodes of ${item.Name ?? "this show"}`} onClick={() => onOpen(item)}><ChevronRight /></Button>
      ) : isPlayable(item) ? (
        <span className="flex shrink-0 gap-1">
          {hasQueue ? <Button type="button" variant="ghost" size="icon" className="size-9" disabled={busy} aria-label={`Play ${title} next`} title="Play next" onClick={() => void onAdd([item], true)}><ListPlus /></Button> : null}
          <Button type="button" variant="outline" size="icon" className="size-9" disabled={busy} aria-label={`Add ${title}`} title="Add to the queue" onClick={() => void onAdd([item], false)}><Plus /></Button>
        </span>
      ) : null}
    </li>
  );
}
