import { useMemo, useState } from "react";
import { ArrowUpRightIcon, CheckIcon, CopyIcon, FileTextIcon, PlusIcon, SearchIcon } from "lucide-react";
import type { MarkdownAdminDocument } from "#dashboard";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { favicons } from "../../../platform/ui/favicons.js";
import { AppSelect } from "../../../platform/ui/components/form-controls.js";
import { Alert } from "../../../platform/ui/components/ui/alert.js";
import { Badge } from "../../../platform/ui/components/ui/badge.js";
import { Button } from "../../../platform/ui/components/ui/button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../../../platform/ui/components/ui/card.js";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../../../platform/ui/components/ui/empty.js";
import { Input } from "../../../platform/ui/components/ui/input.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../platform/ui/components/ui/table.js";
import { useIsMobile } from "../../../platform/ui/components/ui/use-mobile.js";
import { getDocumentsPageData, type DocumentsPageData } from "../../../platform/protected-data.js";
import { formatDateTime } from "../../../platform/ui/lib/format-date.js";
import { PageHeader } from "../../../platform/ui/components/page-header.js";
import { toggleVisibleAll, toggleVisibleRange } from "../../../platform/ui/lib/range-selection.js";
import { countLabel } from "../../../platform/ui/lib/count-label.js";

type CheckpointFilter = "all" | "with" | "without";
type ExpiryFilter = "all" | "24" | "72" | "168";
type SortOrder = "updated-desc" | "expiry-asc" | "created-desc" | "name-asc";

export function DocumentsPage({ initial }: { initial: DocumentsPageData }) {
  const isMobile = useIsMobile();
  const [query, setQuery] = useState("");
  const [checkpoints, setCheckpoints] = useState<CheckpointFilter>("all");
  const [format, setFormat] = useState<"all" | "markdown" | "latex">("all");
  const [expiry, setExpiry] = useState<ExpiryFilter>("all");
  const [sort, setSort] = useState<SortOrder>("updated-desc");
  const [copied, setCopied] = useState<string>();
  const [copyFallback, setCopyFallback] = useState<string>();
  const [mobileLimit, setMobileLimit] = useState(50);
  const [loadedDocuments, setLoadedDocuments] = useState(initial.documents);
  const [nextCursor, setNextCursor] = useState(initial.nextCursor);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string>();
  const documents = useMemo(() => filterDocuments(loadedDocuments, initial.generatedAt, { query, checkpoints, expiry, sort, format }), [checkpoints, expiry, format, loadedDocuments, initial.generatedAt, query, sort]);
  const editedRecently = loadedDocuments.filter((document) => document.updatedAt >= initial.generatedAt - 86_400_000).length;
  const nextExpiry = [...loadedDocuments].sort((left, right) => left.expiresAt - right.expiresAt)[0];
  const expiringSoon = loadedDocuments.filter((document) => document.expiresAt <= initial.generatedAt + 86_400_000).length;
  const withCheckpoints = loadedDocuments.filter((document) => document.checkpointCount > 0).length;
  const visible = isMobile ? documents.slice(0, mobileLimit) : documents;
  const allSelected = visible.length > 0 && visible.every((document) => selectedIds.has(document.token));

  function updateFilter(action: () => void) { setSelectedIds(new Set()); setAnchor(undefined); action(); }
  function toggle(document: MarkdownAdminDocument, shiftKey: boolean) {
    setSelectedIds((current) => toggleVisibleRange(current, visible.map((item) => item.token), anchor, document.token, shiftKey));
    if (!shiftKey) setAnchor(document.token);
  }
  async function loadMore() {
    if (!nextCursor || loading) return;
    setLoading(true); setLoadError(undefined);
    try {
      const page = await getDocumentsPageData({ data: { cursor: nextCursor, asOf: initial.generatedAt } });
      setLoadedDocuments((current) => [...current, ...page.documents.filter((document) => !current.some((item) => item.token === document.token))]);
      setNextCursor(page.nextCursor);
    } catch { setLoadError("Older documents could not be loaded. Try again."); }
    finally { setLoading(false); }
  }
  async function searchRemaining() {
    if (!nextCursor || loading) return;
    setLoading(true); setLoadError(undefined);
    try {
      let cursor: string | undefined = nextCursor;
      const remaining: MarkdownAdminDocument[] = [];
      while (cursor) {
        const page: DocumentsPageData = await getDocumentsPageData({ data: { cursor, asOf: initial.generatedAt } });
        remaining.push(...page.documents); cursor = page.nextCursor;
      }
      setLoadedDocuments((current) => [...current, ...remaining.filter((document) => !current.some((item) => item.token === document.token))]);
      setNextCursor(undefined);
    } catch { setLoadError("Search could not cover all older documents. Try again."); }
    finally { setLoading(false); }
  }
  async function copyLink(document: MarkdownAdminDocument) {
    setCopyFallback(undefined);
    try {
      await navigator.clipboard.writeText(documentUrl(document, initial.publicOrigin));
      setCopied(document.token);
      window.setTimeout(() => setCopied((current) => current === document.token ? undefined : current), 1800);
    } catch { setCopied(undefined); setCopyFallback(documentUrl(document, initial.publicOrigin)); }
  }
  async function copySelected() {
    const links = documents.filter((document) => selectedIds.has(document.token)).map((document) => documentUrl(document, initial.publicOrigin)).join("\n");
    setCopyFallback(undefined);
    try {
      await navigator.clipboard.writeText(links);
      setSelectedIds(new Set());
    } catch { setCopyFallback(links); }
  }
  const selectionBox = (document: MarkdownAdminDocument) => <input type="checkbox" className="size-4 accent-primary" aria-label={`Select ${document.filename}`} checked={selectedIds.has(document.token)} readOnly onClick={(event) => { event.stopPropagation(); toggle(document, event.shiftKey); }} />;

  return <>
    <AppShell product="Document Share" accent="rose" icon={favicons.markdownShare} />
    <main id="main" className="tools-page">
      <PageHeader title="Documents" facts={documentsFacts({ loaded: loadedDocuments.length, more: Boolean(nextCursor), editedRecently, nextExpiryIn: nextExpiry ? remaining(nextExpiry.expiresAt, initial.generatedAt) : undefined })} actions={<Button nativeButton={false} size="sm" render={<a href={new URL("/share", initial.publicOrigin).toString()} target="_blank" rel="noreferrer" />}><PlusIcon />New document<ArrowUpRightIcon /></Button>} />
      {nextCursor ? <Alert className="mb-3">More documents are available. Search and filters apply to loaded documents.</Alert> : null}
      {loadError ? <Alert className="mb-3" variant="destructive" role="alert">{loadError}</Alert> : null}
      {copyFallback ? <Alert className="mb-3" variant="destructive" role="alert">Copy failed. Select and copy the links below.<textarea aria-label="Document links" className="mt-2 w-full rounded border bg-background p-2 text-foreground" readOnly value={copyFallback} onFocus={(event) => event.currentTarget.select()} /></Alert> : null}
      <section className="mb-3 flex flex-wrap items-center gap-2" aria-label="Document filters">
        <label className="relative block w-full sm:max-w-sm"><SearchIcon className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" /><Input className="pl-9" type="search" value={query} onChange={(event) => updateFilter(() => setQuery(event.currentTarget.value))} placeholder="Search file name" aria-label="Search documents" /></label>
        <button type="button" aria-pressed={expiry === "24"} className={`rounded-full border px-3 py-1.5 text-xs ${expiry === "24" ? "border-primary bg-primary/10" : "text-muted-foreground hover:bg-accent"}`} onClick={() => updateFilter(() => setExpiry(expiry === "24" ? "all" : "24"))}>Expires within 24 h <span className="tabular-nums">{expiringSoon}</span></button>
        <button type="button" aria-pressed={checkpoints === "with"} className={`rounded-full border px-3 py-1.5 text-xs ${checkpoints === "with" ? "border-primary bg-primary/10" : "text-muted-foreground hover:bg-accent"}`} onClick={() => updateFilter(() => setCheckpoints(checkpoints === "with" ? "all" : "with"))}>With checkpoints <span className="tabular-nums">{withCheckpoints}</span></button>
        <AppSelect value={format} onValueChange={(value) => { if (value === "all" || value === "markdown" || value === "latex") updateFilter(() => setFormat(value)); }} aria-label="Document format" className="w-36" options={[{ value: "all", label: "All formats" }, { value: "markdown", label: "Markdown" }, { value: "latex", label: "LaTeX" }]} />
        <AppSelect value={sort} onValueChange={(value) => updateFilter(() => setSort(value as SortOrder))} aria-label="Sort documents" className="w-40" options={[{ value: "updated-desc", label: "Recently edited" }, { value: "expiry-asc", label: "Expiring soon" }, { value: "created-desc", label: "Newest created" }, { value: "name-asc", label: "Filename A–Z" }]} />
      </section>
      {selectedIds.size ? <div className="mb-2 flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm"><strong>{selectedIds.size} selected</strong><Button type="button" size="sm" variant="outline" onClick={() => void copySelected()}><CopyIcon />{selectedIds.size === 1 ? "Copy link" : "Copy links"}</Button><Button type="button" size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>Clear</Button></div> : null}
      <Card className="gap-0 overflow-hidden py-0">
        {documents.length === 0 ? <Empty className="min-h-72"><EmptyHeader><EmptyMedia variant="icon"><FileTextIcon /></EmptyMedia><EmptyTitle>{nextCursor ? "No matches in loaded documents" : loadedDocuments.length ? "No documents match" : "No documents yet"}</EmptyTitle><EmptyDescription>{nextCursor ? "Older documents have not been searched yet." : loadedDocuments.length ? "Adjust the filters or create a new document." : "Documents you create while signed in appear here with their expiry and checkpoints."}</EmptyDescription>{!nextCursor && !loadedDocuments.length ? <Button nativeButton={false} size="sm" render={<a href={new URL("/share", initial.publicOrigin).toString()} target="_blank" rel="noreferrer" />}><PlusIcon />New document</Button> : null}{nextCursor ? <Button type="button" disabled={loading} onClick={() => void searchRemaining()}>{loading ? "Searching older documents…" : "Search remaining documents"}</Button> : null}</EmptyHeader></Empty> : isMobile ? <div className="divide-y" role="list" aria-label="Document inventory">{visible.map((document) => <article className="grid gap-2 p-3" key={document.token} role="listitem"><div className="flex items-center gap-3">{selectionBox(document)}<div className="min-w-0 flex-1"><strong className="block truncate text-sm">{document.filename}</strong><span className="text-xs text-muted-foreground">{document.format === "latex" ? "LaTeX" : "Markdown"} · </span><span className="text-xs text-muted-foreground">Edited {relativePast(document.updatedAt, initial.generatedAt)} · {countLabel(document.checkpointCount, "checkpoint")}</span></div><span className={`shrink-0 text-xs ${document.expiresAt - initial.generatedAt <= 86_400_000 ? "text-warning" : "text-muted-foreground"}`}>{remaining(document.expiresAt, initial.generatedAt)} left</span></div><div className="flex justify-end gap-2"><Button type="button" size="sm" variant="outline" aria-label={`Copy link for ${document.filename}`} onClick={() => void copyLink(document)}>{copied === document.token ? <CheckIcon /> : <CopyIcon />}{copied === document.token ? "Copied" : "Copy link"}</Button><Button nativeButton={false} size="sm" variant="outline" aria-label={`Open ${document.filename}`} render={<a href={documentUrl(document, initial.publicOrigin)} target="_blank" rel="noreferrer" />}>Open<ArrowUpRightIcon /></Button></div></article>)}{visible.length < documents.length ? <div className="p-3 text-center"><Button type="button" variant="outline" onClick={() => setMobileLimit((current) => current + 50)}>Show 50 more</Button></div> : null}</div> : <div className="overflow-x-auto"><Table className="a3-select-table"><TableHeader><TableRow><TableHead className="w-10"><input type="checkbox" className="size-4 accent-primary" aria-label="Select all visible documents" checked={allSelected} readOnly onClick={() => setSelectedIds((current) => toggleVisibleAll(current, visible.map((document) => document.token)))} /></TableHead><TableHead>Document</TableHead><TableHead>Last edit</TableHead><TableHead className="text-right">Checkpoints</TableHead><TableHead>Time left</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader><TableBody>{documents.map((document) => <TableRow key={document.token}><TableCell>{selectionBox(document)}</TableCell><TableCell className="min-w-56"><div className="font-medium">{document.filename} <Badge variant="secondary">{document.format === "latex" ? "LaTeX" : "Markdown"}</Badge></div><div className="text-xs text-muted-foreground">Created {relativePast(document.createdAt, initial.generatedAt)}</div></TableCell><TableCell className="text-xs text-muted-foreground">{relativePast(document.updatedAt, initial.generatedAt)}</TableCell><TableCell className="text-right text-xs tabular-nums">{document.checkpointCount}</TableCell><TableCell><span className={document.expiresAt - initial.generatedAt <= 86_400_000 ? "text-warning" : ""}>{remaining(document.expiresAt, initial.generatedAt)} left</span></TableCell><TableCell><div className="flex justify-end gap-1"><Button type="button" variant="ghost" size="icon-sm" aria-label={`Copy link for ${document.filename}`} onClick={() => void copyLink(document)}>{copied === document.token ? <CheckIcon /> : <CopyIcon />}</Button><Button nativeButton={false} variant="ghost" size="icon-sm" aria-label={`Open ${document.filename}`} render={<a href={documentUrl(document, initial.publicOrigin)} target="_blank" rel="noreferrer" />}><ArrowUpRightIcon /></Button></div></TableCell></TableRow>)}</TableBody></Table></div>}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-xs text-muted-foreground"><span>Documents expire 7 days after the last edit, or 30 days when pinned.</span>{nextCursor ? <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void loadMore()}>{loading ? "Loading more documents…" : "Load more documents"}</Button> : null}</div>
      </Card>
    </main>
  </>;
}

/** Header facts. "Edited in the last 24 hours" is measured from the server time, so it renders the same on the server and in the browser. */
export function documentsFacts({ loaded, more, editedRecently, nextExpiryIn }: { loaded: number; more: boolean; editedRecently: number; nextExpiryIn?: string }) {
  const inventory = more ? `${loaded.toLocaleString("en-GB")}+ documents loaded` : `${countLabel(loaded, "document")} active`;
  const edited = `${editedRecently.toLocaleString("en-GB")} edited in the last 24 hours${more ? " among loaded" : ""}`;
  const expiry = nextExpiryIn ? `${more ? "earliest loaded expiry" : "next expiry"} in ${nextExpiryIn}` : "no expiry due";
  return `${inventory} · ${edited} · ${expiry}`;
}

export function filterDocuments(documents: MarkdownAdminDocument[], now: number, filters: { query: string; checkpoints: CheckpointFilter; expiry: ExpiryFilter; sort: SortOrder; format?: "all" | "markdown" | "latex" }) {
  const query = filters.query.trim().toLocaleLowerCase();
  const expiryLimit = filters.expiry === "all" ? null : now + Number(filters.expiry) * 3_600_000;
  return documents.filter((document) => {
    if (filters.format && filters.format !== "all" && (document.format ?? "markdown") !== filters.format) return false;
    if (query && !document.filename.toLocaleLowerCase().includes(query)) return false;
    if (filters.checkpoints === "with" && document.checkpointCount === 0) return false;
    if (filters.checkpoints === "without" && document.checkpointCount > 0) return false;
    return expiryLimit === null || document.expiresAt <= expiryLimit;
  }).sort((left, right) => {
    switch (filters.sort) {
      case "expiry-asc": return left.expiresAt - right.expiresAt;
      case "created-desc": return right.createdAt - left.createdAt;
      case "name-asc": return left.filename.localeCompare(right.filename);
      default: return right.updatedAt - left.updatedAt;
    }
  });
}

function documentUrl(document: MarkdownAdminDocument, publicOrigin: string) { return new URL(`/share/d/${encodeURIComponent(document.filename)}--${encodeURIComponent(document.token)}`, publicOrigin).toString(); }
function relativePast(value: number, now: number) { const minutes = Math.floor(Math.max(0, now - value) / 60_000); if (minutes < 1) return "just now"; if (minutes < 60) return `${minutes}m ago`; const hours = Math.floor(minutes / 60); if (hours < 24) return `${hours}h ago`; return `${Math.floor(hours / 24)}d ago`; }
function remaining(value: number, now: number) { const hours = Math.ceil(Math.max(0, value - now) / 3_600_000); if (hours < 24) return `${hours}h`; const days = Math.ceil(hours / 24); return `${days}d`; }
