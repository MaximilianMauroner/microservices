import { useRouter } from "@tanstack/react-router";
import { CopyIcon, ExternalLinkIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../platform/ui/components/ui/dialog.js";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../platform/ui/components/ui/alert-dialog.js";
import { Input } from "../../platform/ui/components/ui/input.js";
import { Label } from "../../platform/ui/components/ui/label.js";
import { Switch } from "../../platform/ui/components/ui/switch.js";
import { LocalTimestamp } from "../../platform/ui/components/local-time.js";
import { toast } from "../../platform/ui/components/ui/toast.js";
import { formatDateTime, formatDateTimeLocal } from "../../platform/ui/lib/format-date.js";
import { safeErrorMessage } from "../../platform/ui/lib/error-message.js";
import { isScheduled, shortLinkUrl, type ShortLink, type ShortLinkWithVisits } from "./domain.js";
import { createShortLink, deleteShortLink, setShortLinkEnabled, updateShortLink } from "./server-functions.js";
import { VisitChart } from "./visit-chart.js";

/** `publishAt` is the value of a `datetime-local` input, in the browser's time zone. Empty means at once. */
type Draft = { slug: string; targetUrl: string; note: string; enabled: boolean; publishAt: string };
const EMPTY: Draft = { slug: "", targetUrl: "", note: "", enabled: true, publishAt: "" };
type Editing = { current?: ShortLink; draft: Draft };
const MAX_TIMER_MS = 2_147_483_647;

/** Reads a `datetime-local` value. A time the clocks skip in spring would silently move, so it is refused. */
function publishMoment(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime()) || formatDateTimeLocal(at) !== value.slice(0, 16)) throw new Error("This publish time does not exist, because the clocks change then. Pick another time.");
  return at.toISOString();
}

/** The current time, updated when the next scheduled link opens. */
function useScheduleClock(links: readonly ShortLink[]): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const next = Math.min(...links.filter((link) => isScheduled(link, now)).map((link) => Date.parse(link.publishAt!)));
    if (next === Infinity) return;
    const timer = setTimeout(() => setNow(new Date()), Math.min(MAX_TIMER_MS, Math.max(0, next - Date.now()) + 1));
    return () => clearTimeout(timer);
  }, [links, now]);
  return now;
}

/** The admin's list of short links. Each one redirects `/s/:slug` to its address. */
export function ShortLinksManager({ links, publicOrigin, sharedUrl }: { links: readonly ShortLinkWithVisits[]; publicOrigin: string; sharedUrl?: string | undefined }) {
  const router = useRouter();
  const [editing, setEditing] = useState<Editing | undefined>(() => sharedUrl ? { draft: { ...EMPTY, targetUrl: sharedUrl } } : undefined);
  const [removing, setRemoving] = useState<ShortLink>();
  const now = useScheduleClock(links);

  async function save(target: Editing, draft: Draft) {
    // The field has minutes only and no time zone, so an untouched one is not sent: the stored moment stays exact.
    const publishAt = draft.publishAt === target.draft.publishAt ? undefined : draft.publishAt ? publishMoment(draft.publishAt) : null;
    const data = { ...draft, publishAt };
    // The same for the switch: this page may not know that the link was paused elsewhere.
    const enabled = draft.enabled === target.draft.enabled ? undefined : draft.enabled;
    const saved = target.current
      ? await updateShortLink({ data: { currentSlug: target.current.slug, createdAt: target.current.createdAt, ...data, enabled } })
      : await createShortLink({ data });
    // Another link's dialog may be open by now. Close only the one that was saved.
    setEditing((open) => open === target ? undefined : open);
    await router.invalidate();
    toast.add({ title: isScheduled(saved) ? "Link scheduled" : target.current ? "Link saved" : "Link created", description: shortLinkUrl(publicOrigin, saved.slug), type: "success" });
  }

  async function toggle(link: ShortLink, enabled: boolean) {
    try {
      await setShortLinkEnabled({ data: { slug: link.slug, createdAt: link.createdAt, enabled } });
      await router.invalidate();
    } catch (caught) { toast.add({ title: "Could not change the link", description: safeErrorMessage(caught, "Check your connection and try again."), type: "error" }); }
  }

  async function remove(link: ShortLink) {
    try {
      await deleteShortLink({ data: { slug: link.slug, createdAt: link.createdAt } });
      await router.invalidate();
      toast.add({ title: "Link deleted", description: `/s/${link.slug} no longer opens anything.`, type: "success" });
    } catch (caught) { toast.add({ title: "Could not delete the link", description: safeErrorMessage(caught, "Check your connection and try again."), type: "error" }); }
  }

  async function copy(link: ShortLink) {
    try {
      await navigator.clipboard.writeText(shortLinkUrl(publicOrigin, link.slug));
      toast.add({ title: "Short link copied", type: "success" });
    } catch { toast.add({ title: "Copy failed", description: "Clipboard access was denied. Copy the address manually.", type: "error" }); }
  }

  // Dialog state lives here too. Without this, opening or closing a dialog re-renders every row.
  const list = useMemo(() => <ul className="divide-y overflow-hidden rounded-xl border bg-card">
    {links.length ? links.map((link) => {
      const url = shortLinkUrl(publicOrigin, link.slug);
      const scheduled = isScheduled(link, now);
      return <li key={link.slug} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 text-sm">
            <a className={`font-mono font-medium hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-8 pointer-coarse:items-center ${link.enabled ? "" : "text-muted-foreground line-through"}`} href={url} target="_blank" rel="noreferrer">/s/{link.slug}</a>
            {link.enabled ? null : <span className="rounded bg-muted px-1.5 text-xs text-muted-foreground">Paused</span>}
            {scheduled ? <span className="rounded bg-muted px-1.5 text-xs text-muted-foreground">Scheduled</span> : null}
          </p>
          <p className="truncate text-xs text-muted-foreground">→ <a className="hover:text-foreground" href={link.targetUrl} target="_blank" rel="noreferrer">{link.targetUrl}</a></p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {scheduled && link.publishAt ? <>Opens <LocalTimestamp value={link.publishAt} fallback={formatDateTime(link.publishAt)} /> · </> : null}
            {link.note ? <>{link.note} · </> : null}
            {link.clicks === 1 ? "1 visit" : `${link.clicks} visits`}
            {link.lastClickedAt ? <> · last <LocalTimestamp value={link.lastClickedAt} fallback={formatDateTime(link.lastClickedAt)} /></> : null}
          </p>
        </div>
        <VisitChart recent={link.recent} />
        <div className="flex items-center gap-1">
          <Switch checked={link.enabled} onCheckedChange={(checked) => void toggle(link, checked)} aria-label={link.enabled ? `Pause /s/${link.slug}` : `Turn on /s/${link.slug}`} />
          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Copy ${url}`} onClick={() => void copy(link)}><CopyIcon /></Button>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Open the address of /s/${link.slug}`} render={<a href={link.targetUrl} target="_blank" rel="noreferrer" />}><ExternalLinkIcon /></Button>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit /s/${link.slug}`} onClick={() => setEditing({ current: link, draft: { slug: link.slug, targetUrl: link.targetUrl, note: link.note, enabled: link.enabled, publishAt: link.publishAt ? formatDateTimeLocal(new Date(link.publishAt)) : "" } })}><PencilIcon /></Button>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Delete /s/${link.slug}`} onClick={() => setRemoving(link)}><Trash2Icon /></Button>
        </div>
      </li>;
    }) : <li className="p-5 text-sm text-muted-foreground">No short links yet. Create one to share a short address such as {shortLinkUrl(publicOrigin, "example")}.</li>}
  </ul>, [links, now, publicOrigin, router]);

  return <section aria-label="Short links" className="max-w-4xl">
    <div className="mb-3 flex justify-end">
      <Button type="button" onClick={() => setEditing({ draft: EMPTY })}><PlusIcon />New link</Button>
    </div>
    {list}

    <Dialog open={Boolean(editing)} onOpenChange={(open) => { if (!open) setEditing(undefined); }}>
      <DialogContent className="w-[min(30rem,calc(100vw_-_2rem))]">
        {editing ? <ShortLinkForm key={editing.current?.slug ?? ""} current={editing.current?.slug} initial={editing.draft} publicOrigin={publicOrigin} onSave={(draft) => save(editing, draft)} onCancel={() => setEditing(undefined)} /> : null}
      </DialogContent>
    </Dialog>

    <AlertDialog open={Boolean(removing)} onOpenChange={(open) => { if (!open) setRemoving(undefined); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete /s/{removing?.slug}?</AlertDialogTitle>
          <AlertDialogDescription>People who open it will see “This link does not exist”. Pause it instead if you may need it again.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { const link = removing; setRemoving(undefined); if (link) void remove(link); }}>Delete link</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
}

/** Owns the typed draft, so typing does not re-render the list behind the dialog. */
function ShortLinkForm({ current, initial, publicOrigin, onSave, onCancel }: { current: string | undefined; initial: Draft; publicOrigin: string; onSave: (draft: Draft) => Promise<void>; onCancel: () => void }) {
  const [draft, setAll] = useState(initial);
  const setDraft = (patch: Partial<Draft>) => setAll((previous) => ({ ...previous, ...patch }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const shown = useRef(false);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);

  async function submit() {
    setBusy(true); setError(undefined);
    try { await onSave(draft); }
    catch (caught) {
      const message = safeErrorMessage(caught, "The link could not be saved. Check your connection and try again.");
      if (shown.current) setError(message);
      else toast.add({ title: `Could not save /s/${current ?? draft.slug}`, description: message, type: "error" });
    } finally { setBusy(false); }
  }

  return <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="grid gap-4">
    <DialogHeader>
      <DialogTitle>{current ? "Edit short link" : "New short link"}</DialogTitle>
      <DialogDescription>Anyone with the short address is sent on to the address you enter.</DialogDescription>
    </DialogHeader>
    <div className="grid gap-1.5">
      <Label htmlFor="short-link-slug">Short address</Label>
      <div className="flex items-center gap-1">
        <span className="shrink-0 font-mono text-sm text-muted-foreground">{publicOrigin.replace(/^https?:\/\//, "")}/s/</span>
        <Input id="short-link-slug" className="font-mono" value={draft.slug} onChange={(event) => setDraft({ slug: event.target.value.toLowerCase() })} placeholder="nat27_wow" maxLength={63} pattern="[a-z0-9][a-z0-9_\-]{0,62}" autoCapitalize="none" autoCorrect="off" spellCheck={false} required autoFocus />
      </div>
      <p className="text-xs text-muted-foreground">Lowercase letters, digits, hyphens and underscores.</p>
    </div>
    <div className="grid gap-1.5">
      <Label htmlFor="short-link-target">Opens</Label>
      <Input id="short-link-target" type="text" inputMode="url" value={draft.targetUrl} onChange={(event) => setDraft({ targetUrl: event.target.value })} placeholder="https://example.com/page" maxLength={2048} autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
    </div>
    <div className="grid gap-1.5">
      <Label htmlFor="short-link-note">Note <span className="font-normal text-muted-foreground">(optional, only you see it)</span></Label>
      <Input id="short-link-note" value={draft.note} onChange={(event) => setDraft({ note: event.target.value })} maxLength={200} />
    </div>
    <div className="grid gap-1.5">
      <Label htmlFor="short-link-publish-at">Publish at <span className="font-normal text-muted-foreground">(optional, your time)</span></Label>
      <Input id="short-link-publish-at" type="datetime-local" value={draft.publishAt} onChange={(event) => setDraft({ publishAt: event.target.value })} />
      <p className="text-xs text-muted-foreground">{draft.enabled ? "Until then the link shows “This link does not exist”. Leave it empty to publish at once." : "The link is off, so it stays closed at this time too."}</p>
    </div>
    <label className="flex items-center gap-2 text-sm"><Switch checked={draft.enabled} onCheckedChange={(checked) => setDraft({ enabled: checked })} />Link is on</label>
    {current && current !== draft.slug.trim() ? <p className="text-sm text-muted-foreground">/s/{current} will stop working.</p> : null}
    {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
    <DialogFooter>
      <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      <Button type="submit" disabled={busy || !draft.slug.trim() || !draft.targetUrl.trim()}>{busy ? "Saving…" : current ? "Save link" : "Create link"}</Button>
    </DialogFooter>
  </form>;
}
