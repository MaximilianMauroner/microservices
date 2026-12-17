import { useCallback, useEffect, useRef, useState } from "react";
import { scrollBehavior } from "../../../platform/ui/lib/scroll-motion.js";
import { Check, Copy, Download, Link2, Plus, RotateCcw, X } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "../../../platform/ui/components/ui/alert-dialog.js";
import { Alert } from "../../../platform/ui/components/ui/alert.js";
import { Badge } from "../../../platform/ui/components/ui/badge.js";
import { Button } from "../../../platform/ui/components/ui/button.js";
import { NativeSelect } from "../../../platform/ui/components/ui/native-select.js";
import { Card } from "../../../platform/ui/components/ui/card.js";
import { formatDateTime } from "../../../platform/ui/lib/format-date.js";
import { LocalTimestamp } from "../../../platform/ui/components/local-time.js";
import { countLabel } from "../../../platform/ui/lib/count-label.js";
import { useCopyToClipboard } from "../../../platform/ui/lib/use-copy-to-clipboard.js";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { PageHeader } from "../../../platform/ui/components/page-header.js";
import { favicons } from "../../../platform/ui/favicons.js";

type UploadLinkSummary = {
  id: string;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
  fileCount: number;
};

type CreatedUploadLink = UploadLinkSummary & { url: string };

/** The one operation that is running, so its control can say so. */
type PendingOperation = { kind: "create" } | { kind: "older" } | { kind: "revoke"; id: string };

/** Server messages are written for people; network and parse failures are not. */
class UploadLinkError extends Error {}

const durations = [
  { label: "1 hour", value: 60 * 60 * 1000 },
  { label: "1 day", value: 24 * 60 * 60 * 1000 },
  { label: "3 days", value: 3 * 24 * 60 * 60 * 1000 },
  { label: "7 days", value: 7 * 24 * 60 * 60 * 1000 },
  { label: "30 days", value: 30 * 24 * 60 * 60 * 1000 }
] as const;

export function ReceiveFilesPage() {
  return <><AppShell product="Publisher" accent="violet" icon={favicons.publisher} /><main id="main" className="tools-page"><PageHeader title="Receive files" facts="People with an active link can send you files without signing in." /><UploadLinkManager /></main></>;
}

export function UploadLinkManager() {
  const [links, setLinks] = useState<UploadLinkSummary[]>([]);
  const [durationMs, setDurationMs] = useState<number>(durations[1].value);
  const [created, setCreated] = useState<CreatedUploadLink>();
  const [nextCursor, setNextCursor] = useState<string>();
  const [pending, setPending] = useState<PendingOperation>();
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string>();
  const [revokeId, setRevokeId] = useState<string>();
  const linksRevision = useRef(0);
  const { copy, copied, failed: copyFailed } = useCopyToClipboard();
  const scrollToCreated = useCallback((node: HTMLDivElement | null) => {
    node?.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
  }, []);
  const busy = pending !== undefined;
  const loading = loadState === "loading";
  const locked = busy || loading;

  async function loadLinks() {
    const revision = ++linksRevision.current;
    setError(undefined);
    setLoadState("loading");
    await fetch("/api/upload-links", { headers: { Accept: "application/json" } })
      .then(async (response) => {
        if (!response.ok) throw new UploadLinkError("Upload links could not be loaded. Try again.");
        return response.json() as Promise<{ links: UploadLinkSummary[]; nextCursor?: string }>;
      })
      .then((payload) => {
        if (revision !== linksRevision.current) return;
        setLinks(payload.links);
        setNextCursor(payload.nextCursor);
        setLoadState("ready");
      })
      .catch((reason: unknown) => {
        if (revision === linksRevision.current) {
          setError(failureMessage(reason, "Upload links could not be loaded. Check your connection and try again."));
          setLoadState("error");
        }
      });
  }

  async function loadOlderLinks() {
    if (!nextCursor || locked) return;
    setPending({ kind: "older" });
    setError(undefined);
    try {
      const response = await fetch(`/api/upload-links?cursor=${encodeURIComponent(nextCursor)}`, {
        headers: { Accept: "application/json" }
      });
      if (!response.ok) throw new UploadLinkError("Older upload links could not be loaded. Try again.");
      const payload = await response.json() as { links: UploadLinkSummary[]; nextCursor?: string };
      setLinks((current) => [...current, ...payload.links]);
      setNextCursor(payload.nextCursor);
    } catch (reason) {
      setError(failureMessage(reason, "Older upload links could not be loaded. Check your connection and try again."));
    } finally {
      setPending(undefined);
    }
  }

  useEffect(() => {
    void loadLinks();
  }, []);

  async function createLink() {
    setPending({ kind: "create" });
    if (loadState !== "error") setError(undefined);
    try {
      const response = await fetch(`/api/upload-links?durationMs=${durationMs}`, {
        method: "POST",
        headers: { Accept: "application/json" }
      });
      const payload = await response.json().catch(() => ({})) as CreatedUploadLink & { message?: string };
      if (!response.ok) throw new UploadLinkError(payload.message ?? "The upload link could not be created. Try again.");
      if (!payload.id || !payload.url) throw new UploadLinkError("The upload link could not be read. Refresh the list to check whether it was created.");
      linksRevision.current += 1;
      setCreated(payload);
      setLinks((current) => [payload, ...current]);
    } catch (reason) {
      setError(failureMessage(reason, "The upload link could not be created. Check your connection and try again."));
    } finally {
      setPending(undefined);
    }
  }

  async function revokeLink(id: string) {
    setPending({ kind: "revoke", id });
    setError(undefined);
    try {
      const response = await fetch(`/api/upload-links/${id}`, { method: "DELETE", headers: { Accept: "application/json" } });
      if (!response.ok) throw new UploadLinkError("The upload link could not be revoked. Try again.");
      linksRevision.current += 1;
      const revokedAt = new Date().toISOString();
      setLinks((current) => current.map((link) => link.id === id ? { ...link, revokedAt } : link));
      if (created?.id === id) setCreated((current) => current ? { ...current, revokedAt } : current);
    } catch (reason) {
      setError(failureMessage(reason, "The upload link could not be revoked. Check your connection and try again."));
    } finally {
      setPending(undefined);
    }
  }

  function copyCreated(key: string) {
    if (created) void copy(created.url, key);
  }

  const now = Date.now();
  return (
    <section aria-labelledby="upload-links-title">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="upload-links-title" className="text-sm font-semibold">Upload links</h2>
        <div className="flex items-center gap-2"><NativeSelect className="w-32" aria-label="Link duration" value={durationMs} onChange={(event) => setDurationMs(Number(event.currentTarget.value))} disabled={locked}>{durations.map((duration) => <option key={duration.value} value={duration.value}>{duration.label}</option>)}</NativeSelect><Button type="button" size="sm" onClick={() => void createLink()} disabled={locked}><Plus /> {pending?.kind === "create" ? "Creating…" : "Create link"}</Button><Button type="button" variant="outline" size="icon-sm" aria-label={loading ? "Refreshing links" : "Refresh links"} onClick={() => void loadLinks()} disabled={locked}><RotateCcw className={loading ? "animate-spin motion-reduce:animate-none" : undefined} /></Button></div>
      </div>
      {error ? <Alert className="mb-3" variant="destructive"><span>{error}</span>{loadState === "error" ? <Button type="button" variant="outline" size="sm" className="mt-2 w-fit" onClick={() => void loadLinks()}>Try again</Button> : null}</Alert> : null}
        {created && !created.revokedAt ? <Card key={created.id} ref={scrollToCreated} className="mb-3 gap-3 border border-primary/30 bg-secondary p-4" aria-live="polite">
          <div className="flex items-center gap-2"><Badge>New link</Badge><span className="text-xs text-muted-foreground">Copy this link now. You won’t be able to see it again.</span></div>
          <p className="mt-3 break-all font-mono text-xs">{created.url}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2"><Button type="button" variant="outline" size="sm" onClick={() => copyCreated("card")}>{copied("card") ? <><Check /> Copied</> : <><Copy /> Copy link</>}</Button><Button nativeButton={false} variant="outline" size="sm" render={<a href={created.url} target="_blank" rel="noreferrer" />}><Link2 /> Open link</Button><span role="status" className="text-xs text-muted-foreground">{copied("card") || copied("row") ? "Link copied to the clipboard." : copyFailed ? "Copy failed. Select the link above and copy it manually." : ""}</span></div>
        </Card> : null}
      {loading && links.length === 0 ? <p role="status" aria-busy="true" className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">Loading upload links…</p> : links.length > 0 ? <div className="overflow-x-auto rounded-xl border bg-card" aria-label="Upload links"><table className="w-full text-left text-sm"><thead className="border-b text-xs text-muted-foreground"><tr><th className="px-4 py-2">Link</th><th className="px-4 py-2">Status</th><th className="hidden px-4 py-2 text-right sm:table-cell">Files</th><th className="hidden px-4 py-2 sm:table-cell">Expires</th><th className="px-4 py-2 text-right"><span className="sr-only">Actions</span></th></tr></thead><tbody className="divide-y">
        {links.map((link) => {
          const active = !link.revokedAt && new Date(link.expiresAt).getTime() > now;
          const revoking = pending?.kind === "revoke" && pending.id === link.id;
          return <tr key={link.id}><td className="px-4 py-2"><strong className="block text-xs font-medium">Created <Timestamp value={link.createdAt} /></strong><span className="block text-xs text-muted-foreground sm:hidden">{countLabel(link.fileCount, "file")} · expires <Timestamp value={link.expiresAt} /></span></td><td className="px-4 py-2"><Badge variant={active ? "positive" : "secondary"}>{link.revokedAt ? "Revoked" : active ? "Active" : "Expired"}</Badge></td><td className="hidden px-4 py-2 text-right tabular-nums sm:table-cell">{link.fileCount}</td><td className="hidden px-4 py-2 text-xs text-muted-foreground sm:table-cell"><Timestamp value={link.expiresAt} /></td><td className="px-4 py-2"><div className="flex justify-end gap-1">{active && created?.id === link.id ? <Button type="button" variant="ghost" size="icon-sm" aria-label={copied("row") ? "Upload link copied" : "Copy upload link"} onClick={() => copyCreated("row")}>{copied("row") ? <Check /> : <Copy />}</Button> : null}{link.fileCount > 0 ? <Button nativeButton={false} variant="ghost" size="icon-sm" aria-label="Download received files" render={<a href={`/api/upload-links/${link.id}/download`} />}><Download /></Button> : null}{!link.revokedAt ? <AlertDialog open={revokeId === link.id} onOpenChange={(open) => setRevokeId(open ? link.id : undefined)}><AlertDialogTrigger render={<Button type="button" variant="destructive-subtle" size="sm" disabled={locked} />}><X /> {revoking ? "Revoking…" : "Revoke…"}</AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Revoke this upload link?</AlertDialogTitle><AlertDialogDescription>People can no longer upload through this link. Files already received remain available.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { setRevokeId(undefined); void revokeLink(link.id); }}>Revoke link</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog> : null}</div></td></tr>;
        })}</tbody></table>{nextCursor ? <div className="flex justify-center border-t p-3"><Button type="button" variant="outline" size="sm" onClick={() => void loadOlderLinks()} disabled={locked}>{pending?.kind === "older" ? "Loading older links…" : "Load older links"}</Button></div> : null}<p className="border-t px-4 py-3 text-xs text-muted-foreground">For your security, a link can only be copied right after you create it.</p></div> : loadState === "ready" ? <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">No upload links yet. Create one to receive files.</p> : null}
    </section>
  );
}

function Timestamp({ value }: { value: string }) {
  return <LocalTimestamp value={value} fallback={formatDateTime(value)} />;
}

function failureMessage(reason: unknown, fallback: string) {
  return reason instanceof UploadLinkError ? reason.message : fallback;
}
