import { DEFAULT_UPLOAD_LIST_CRITERIA, UPLOAD_CATEGORIES, isUploadCategory, serializeUploadListCriteria, uploadListPath, type UploadListCriteria } from "../upload-list.js";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { uploadDirectFile } from "./direct-upload.js";
import type { RefObject } from "react";
import { Link } from "@tanstack/react-router";
import {
  Check,
  Copy,
  CalendarClock,
  Download,
  ExternalLink,
  FileText,
  Folder,
  RefreshCw,
  Search,
  Trash2,
  Upload
} from "lucide-react";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { LocalTimestamp } from "../../../platform/ui/components/local-time.js";
import { countLabel } from "../../../platform/ui/lib/count-label.js";
import { Segmented } from "../../../platform/ui/components/segmented.js";
import { favicons } from "../../../platform/ui/favicons.js";
import { AppSelect } from "../../../platform/ui/components/form-controls.js";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from "../../../platform/ui/components/ui/alert-dialog.js";
import { Alert } from "../../../platform/ui/components/ui/alert.js";
import { Badge } from "../../../platform/ui/components/ui/badge.js";
import { Button } from "../../../platform/ui/components/ui/button.js";
import { Card } from "../../../platform/ui/components/ui/card.js";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../platform/ui/components/ui/dialog.js";
import { Input } from "../../../platform/ui/components/ui/input.js";
import { NativeSelect } from "../../../platform/ui/components/ui/native-select.js";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../../platform/ui/components/ui/sheet.js";
import { useIsMobile } from "../../../platform/ui/components/ui/use-mobile.js";
import { Switch } from "../../../platform/ui/components/ui/switch.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "../../../platform/ui/components/ui/table.js";
import type { ManagePageData, UploadInventorySummary, UploadSummary } from "../../../platform/protected-data.js";
import { fetchPublisherRead, waitForPublisher } from "./publisher-request.js";
import { formatDateTime } from "../../../platform/ui/lib/format-date.js";
import { PageHeader } from "../../../platform/ui/components/page-header.js";
import { toggleVisibleAll, toggleVisibleRange } from "../../../platform/ui/lib/range-selection.js";
import { safeErrorMessage } from "../../../platform/ui/lib/error-message.js";
import { useCopyToClipboard } from "../../../platform/ui/lib/use-copy-to-clipboard.js";
import { uploadErrorFallback } from "./upload-errors.js";

type KindFilter = UploadListCriteria["kind"];
type ExpiryFilter = UploadListCriteria["expiry"];
type SortOrder = UploadListCriteria["sort"];
type ProjectUsageGroup = {
  label: string;
  projects: Array<[string, number]>;
};

const ALL_PROJECTS = "__all__";
const UNASSIGNED_PROJECT = "__unassigned__";

export function ManagePage({ initial }: { initial: ManagePageData }) {
  const isMobile = useIsMobile();
  const [uploads, setUploads] = useState(initial.uploads);
  const [nextCursor, setNextCursor] = useState(initial.nextCursor);
  const [summary, setSummary] = useState<UploadInventorySummary>(() => initial.summary ?? summarizeLoaded(initial.uploads));
  const [selectedId, setSelectedId] = useState<string | undefined>(initial.uploads[0]?.id);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [selectionAnchor, setSelectionAnchor] = useState<string>();
  const [projectFilter, setProjectFilter] = useState(ALL_PROJECTS);
  const [query, setQuery] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [category, setCategory] = useState<UploadListCriteria["category"]>("all");
  const [kind, setKind] = useState<KindFilter>("all");
  const [expiry, setExpiry] = useState<ExpiryFilter>("all");
  const [sort, setSort] = useState<SortOrder>("newest");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: ReactNode; tone: "success" | "error" }>();
  const [readFailed, setReadFailed] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const replaceInput = useRef<HTMLInputElement>(null);
  const inspectorSheet = useRef<HTMLDivElement>(null);
  const bulkCopy = useCopyToClipboard();
  const criteria = useMemo<UploadListCriteria>(() => ({
    q: searchQuery.trim().normalize("NFKC").toLowerCase(), kind, expiry, category, sort,
    project: projectFilter === ALL_PROJECTS ? { mode: "all" } : projectFilter === UNASSIGNED_PROJECT
      ? { mode: "unassigned" } : { mode: "named", name: projectFilter }
  }), [searchQuery, kind, expiry, category, sort, projectFilter]);
  const criteriaKey = serializeUploadListCriteria(criteria);
  const filtersActive = serializeUploadListCriteria({ ...criteria, sort: DEFAULT_UPLOAD_LIST_CRITERIA.sort }) !== serializeUploadListCriteria(DEFAULT_UPLOAD_LIST_CRITERIA);
  const criteriaRef = useRef(criteria);
  criteriaRef.current = criteria;
  const criteriaKeyRef = useRef(criteriaKey);
  criteriaKeyRef.current = criteriaKey;
  const loadedCriteria = useRef(serializeUploadListCriteria(DEFAULT_UPLOAD_LIST_CRITERIA));
  const readController = useRef<AbortController | undefined>(undefined);
  const firstCriteriaEffect = useRef(true);

  useEffect(() => {
    const timer = setTimeout(() => setSearchQuery(query), 250);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (firstCriteriaEffect.current) { firstCriteriaEffect.current = false; return; }
    setUploads([]);
    setNextCursor(undefined);
    void refresh();
    return () => readController.current?.abort();
  }, [criteriaKey]);
  useEffect(() => () => readController.current?.abort(), []);

  const projects = useMemo(() => summary.projects
    .map(({ project, count }) => [project ?? UNASSIGNED_PROJECT, count] as [string, number])
    .sort(([left], [right]) => left === UNASSIGNED_PROJECT ? 1 : right === UNASSIGNED_PROJECT ? -1 : left.localeCompare(right)), [summary]);
  const visibleUploads = uploads;
  const selected = visibleUploads.find((upload) => upload.id === selectedId);
  useEffect(() => { setSelectedIds(new Set()); setSelectionAnchor(undefined); }, [criteriaKey]);
  useEffect(() => {
    function onDelete(event: KeyboardEvent) {
      const target = event.target;
      if (event.key !== "Delete" || selectedIds.size === 0 || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable)) return;
      event.preventDefault();
      setBulkConfirmOpen(true);
    }
    window.addEventListener("keydown", onDelete);
    return () => window.removeEventListener("keydown", onDelete);
  }, [selectedIds]);

  function toggleSelection(id: string, shiftKey: boolean, additive = true) {
    const ids = visibleUploads.map((upload) => upload.id);
    setSelectedIds((current) => toggleVisibleRange(additive ? current : new Set(), ids, selectionAnchor, id, shiftKey));
    if (!shiftKey) setSelectionAnchor(id);
  }

  async function revokeSelection() {
    const ids = visibleUploads.filter((upload) => selectedIds.has(upload.id));
    setBulkConfirmOpen(false);
    if (!ids.length) return;
    setBusy(true);
    const revoked: string[] = [];
    try {
      await waitForPublisher();
      for (const upload of ids) {
        const response = await fetch(`/api/external-uploads/${upload.id}`, { method: "DELETE", credentials: "same-origin" });
        if (!response.ok) await readPayload(response, `${upload.filename} could not be revoked. Refresh, then try again.`);
        revoked.push(upload.id);
      }
      setMessage({ text: `${countLabel(revoked.length, "share link")} revoked. ${revoked.length === 1 ? "It no longer works" : "They no longer work"}.`, tone: "success" });
    } catch (error) {
      setMessage({ text: `${countLabel(revoked.length, "file")} revoked. ${errorMessage(error, "The remaining files could not be revoked. Refresh, then try again.")}`, tone: "error" });
    } finally {
      setUploads((current) => current.filter((upload) => !revoked.includes(upload.id)));
      setSelectedIds(new Set());
      if (revoked.length) await refresh();
      setBusy(false);
    }
  }

  async function readInventory(cursor?: string, announce = false) {
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    const requestCriteria = criteriaRef.current;
    const requestKey = serializeUploadListCriteria(requestCriteria);
    setBusy(true);
    try {
      const response = await fetchPublisherRead(uploadListPath(requestCriteria, cursor), {
        credentials: "same-origin", signal: controller.signal
      });
      const payload = await readPayload<ManagePageData>(response, LOAD_FAILED);
      if (controller.signal.aborted || criteriaKeyRef.current !== requestKey) return;
      setReadFailed(false);
      loadedCriteria.current = requestKey;
      setUploads((current) => cursor ? [...current, ...payload.uploads] : payload.uploads);
      setNextCursor(payload.nextCursor);
      if (payload.summary) setSummary(payload.summary);
      if (!cursor) {
        const visibleIds = new Set(payload.uploads.map((upload) => upload.id));
        setSelectedId((current) => current && visibleIds.has(current) ? current : payload.uploads[0]?.id);
        setSelectedIds((current) => new Set([...current].filter((id) => visibleIds.has(id))));
        setSelectionAnchor((current) => current && visibleIds.has(current) ? current : undefined);
      }
      if (announce) setMessage({ text: "Published files refreshed.", tone: "success" });
      return true;
    } catch (error) {
      if (!controller.signal.aborted && criteriaKeyRef.current === requestKey) {
        setReadFailed(true);
        setMessage({ text: errorMessage(error, LOAD_FAILED), tone: "error" });
      }
    } finally {
      if (readController.current === controller) setBusy(false);
    }
  }

  async function refresh(options: { announce?: boolean } = {}) {
    return readInventory(undefined, options.announce);
  }

  async function loadOlder() {
    if (!nextCursor || busy || loadedCriteria.current !== criteriaKey) return;
    await readInventory(nextCursor);
  }

  function selectProject(value: string) { setProjectFilter(value); }

  function clearFilters() {
    setQuery("");
    setSearchQuery("");
    setKind("all");
    setExpiry("all");
    setCategory("all");
    setProjectFilter(ALL_PROJECTS);
  }

  async function replaceSelected(file: File) {
    if (!selected || selected.kind !== "html") return;
    setBusy(true);
    setMessage(undefined);
    try {
      await waitForPublisher();
      const updated = await uploadDirectFile(file, {
        onProgress: () => {}, onProcessing: () => {}, registerXhr: () => {}, isCancelled: () => false
      }, { kind: "html", replaceId: selected.id });
      if (await refresh()) {
        setMessage({ text: `${updated.filename} replaced the file without changing its link.`, tone: "success" });
      }
    } catch (error) {
      setMessage({ text: errorMessage(error, uploadErrorFallback(error)), tone: "error" });
    } finally {
      setBusy(false);
      if (replaceInput.current) replaceInput.current.value = "";
    }
  }

  async function changeProject(project: string) {
    if (!selected || selected.kind !== "html") return;
    setBusy(true);
    setMessage(undefined);
    try {
      await waitForPublisher();
      const response = await fetch(`/api/external-uploads/${selected.id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project })
      });
      await readPayload(response, PROJECT_FAILED);
      setUploads((current) => current.map((upload) => upload.id === selected.id
        ? { ...upload, project }
        : upload));
      if (await refresh()) {
        setMessage({ text: `Moved ${selected.filename} to ${project}.`, tone: "success" });
      }
    } catch (error) {
      setMessage({ text: errorMessage(error, PROJECT_FAILED), tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function changeFileExpiry(expiresAt: string | null) {
    if (!selected || selected.kind !== "file") return false;
    setBusy(true);
    setMessage(undefined);
    try {
      await waitForPublisher();
      const response = await fetch(`/api/external-uploads/${selected.id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expiresAt })
      });
      const updated = await readPayload<{ expiresAt: string | null }>(response, EXPIRY_FAILED);
      setUploads((current) => current.map((upload) => {
        if (upload.id !== selected.id) return upload;
        const { expiresAt: _oldExpiry, ...withoutExpiry } = upload;
        return updated.expiresAt ? { ...withoutExpiry, expiresAt: updated.expiresAt } : withoutExpiry;
      }));
      if (await refresh()) {
        setMessage({
          text: updated.expiresAt
            ? <>{selected.filename} now expires <LocalTimestamp value={updated.expiresAt} fallback={formatDateTime(updated.expiresAt)} />.</>
            : `${selected.filename} is now permanent and remains available until revoked.`,
          tone: "success"
        });
      }
      return true;
    } catch (error) {
      setMessage({ text: errorMessage(error, EXPIRY_FAILED), tone: "error" });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function revokeSelected() {
    if (!selected) return;
    setBusy(true);
    setMessage(undefined);
    try {
      await waitForPublisher();
      const response = await fetch(`/api/external-uploads/${selected.id}`, {
        method: "DELETE",
        credentials: "same-origin"
      });
      if (!response.ok) await readPayload(response, REVOKE_FAILED);
      setUploads((current) => current.filter((upload) => upload.id !== selected.id));
      if (await refresh()) {
        setMessage({ text: `${selected.filename} was revoked. Its share link no longer works.`, tone: "success" });
      }
    } catch (error) {
      setMessage({ text: errorMessage(error, REVOKE_FAILED), tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  function copySelectedLinks() {
    const urls = visibleUploads.filter((upload) => selectedIds.has(upload.id)).map((upload) => upload.url);
    if (urls.length) void bulkCopy.copy(urls.join("\n"));
  }

  return (
    <>
      <AppShell product="Publisher" accent="violet" icon={favicons.publisher} />
      <main id="main" className="tools-page">
        <PageHeader title="Library" facts={`${countLabel(summary.total, "file")} in ${countLabel(summary.projects.length, "project")} · ${formatBytes(summary.activeBytes)} active storage`} actions={<>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void refresh({ announce: true })}>
              <RefreshCw /> Refresh
            </Button>
            <Button nativeButton={false} size="sm" render={<Link to="/publisher" preload="intent" />}>
              <Upload /> Publish new
            </Button>
          </>} />

        {message ? <Alert className="mb-4" variant={message.tone === "error" ? "destructive" : "default"}>{message.text}</Alert> : null}

        <section className="mb-3 grid gap-2" aria-label="File filters">
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative block min-w-[16rem] flex-1">
              <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input className="pl-9" value={query} maxLength={200} onChange={(event) => { setQuery(event.currentTarget.value); }} placeholder="Search names, IDs, or projects" aria-label="Search files" />
            </label>
            <div className="flex flex-wrap gap-2">
              <NativeSelect aria-label="Project" className="w-44" value={projectFilter} onChange={(event) => selectProject(event.currentTarget.value)}><option value={ALL_PROJECTS}>All projects</option>{projects.find(([value]) => value === UNASSIGNED_PROJECT) ? <option value={UNASSIGNED_PROJECT}>Unassigned ({projects.find(([value]) => value === UNASSIGNED_PROJECT)?.[1]})</option> : null}{groupProjectsByUsage(projects).map((group) => <optgroup key={group.label} label={group.label}>{group.projects.map(([value, count]) => <option key={value} value={value}>{value} ({count})</option>)}</optgroup>)}</NativeSelect>
              <NativeSelect aria-label="File category" className="w-36" value={category} onChange={(event) => { const value = event.currentTarget.value; if (value === "all" || isUploadCategory(value)) setCategory(value); }}><option value="all">All categories</option>{UPLOAD_CATEGORIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</NativeSelect>
              <AppSelect value={sort} onValueChange={(value) => { setSort(value as SortOrder); }} aria-label="Sort files" className="w-40" options={[{ value: "newest", label: "Newest" }, { value: "oldest", label: "Oldest" }, { value: "filename", label: "Filename" }, { value: "expiry", label: "Expiry" }, { value: "size", label: "Largest first" }]} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented<KindFilter> label="File type" value={kind} onValue={setKind} options={[
              ["all", <>Any type <FilterCount value={summary.total} /></>],
              ["html", "Pages"],
              ["file", "Downloads"]
            ]} />
            <Segmented<ExpiryFilter> label="Expiry" value={expiry} onValue={setExpiry} options={[
              ["all", "Any expiry"],
              ["24h", <>Expiring soon <FilterCount value={summary.expiringSoon} /></>],
              ["7d", "Next 7 days"],
              ["persistent", <>Permanent <FilterCount value={summary.permanent} /></>]
            ]} />
          </div>
        </section>

        {selectedIds.size ? <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm"><strong>{selectedIds.size} selected</strong><Button type="button" size="sm" variant="outline" onClick={copySelectedLinks}>{bulkCopy.copied() ? <><Check /> Copied</> : <><Copy /> {selectedIds.size === 1 ? "Copy link" : "Copy links"}</>}</Button><Button type="button" size="sm" variant="destructive-subtle" disabled={busy} onClick={() => setBulkConfirmOpen(true)}><Trash2 />Revoke selected…</Button><Button type="button" size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>Clear selection</Button><span role="status" className="text-xs text-muted-foreground">{bulkCopy.copied() ? (selectedIds.size === 1 ? "Link copied." : `${countLabel(selectedIds.size, "link")} copied.`) : ""}</span>{bulkCopy.failed ? <span role="alert" className="text-xs text-destructive">Could not copy the links. Open each file to copy its address.</span> : null}</div> : null}
        <section className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]" aria-label="File library">
          <ArtifactTable uploads={visibleUploads} loaded={uploads.length} total={summary.total} filtered={filtersActive} readFailed={readFailed} onRetry={() => void refresh()} onClearFilters={clearFilters} selectedId={selectedId} selectedIds={selectedIds} onToggle={toggleSelection} onToggleAll={() => setSelectedIds((current) => toggleVisibleAll(current, visibleUploads.map((upload) => upload.id)))} onSelect={(id) => { setSelectedId(id); setMobileInspectorOpen(true); }} hasMore={Boolean(nextCursor)} busy={busy} onLoadMore={loadOlder} />
          {!isMobile ? <ArtifactInspector
            key={selected?.id ?? "none"}
            upload={selected}
            busy={busy}
            knownProjects={projects.map(([project]) => project)}
            replaceInput={replaceInput}
            onReplace={replaceSelected}
            onChangeProject={changeProject}
            onChangeExpiry={changeFileExpiry}
            onRevoke={revokeSelected}
          /> : null}
        </section>
        {isMobile ? <Sheet open={mobileInspectorOpen} onOpenChange={setMobileInspectorOpen}><SheetContent ref={inspectorSheet} initialFocus={inspectorSheet} className="w-full overflow-y-auto"><SheetHeader className="border-b"><SheetTitle>File details</SheetTitle><SheetDescription>Inspect and manage one shared file.</SheetDescription></SheetHeader><div className="p-4 pt-0"><ArtifactInspector key={selected?.id ?? "none"} upload={selected} busy={busy} knownProjects={projects.map(([project]) => project)} replaceInput={replaceInput} onReplace={replaceSelected} onChangeProject={changeProject} onChangeExpiry={changeFileExpiry} onRevoke={revokeSelected} /></div></SheetContent></Sheet> : null}
        <AlertDialog open={bulkConfirmOpen} onOpenChange={setBulkConfirmOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Revoke {countLabel(selectedIds.size, "selected file")}?</AlertDialogTitle><AlertDialogDescription>{selectedIds.size === 1 ? "Its share link stops" : "Their share links stop"} working immediately. This cannot be undone.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => void revokeSelection()}>Revoke permanently</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      </main>
    </>
  );
}

export function groupProjectsByUsage(projects: Array<[string, number]>): ProjectUsageGroup[] {
  const assigned = projects
    .filter(([project]) => project !== UNASSIGNED_PROJECT)
    .toSorted(([leftProject, leftCount], [rightProject, rightCount]) => rightCount - leftCount || leftProject.localeCompare(rightProject));
  const definitions: Array<{ label: string; minimum: number; maximum: number }> = [
    { label: "100+ uses", minimum: 100, maximum: Number.POSITIVE_INFINITY },
    { label: "10–99 uses", minimum: 10, maximum: 99 },
    { label: "2–9 uses", minimum: 2, maximum: 9 },
    { label: "One-off projects", minimum: 1, maximum: 1 }
  ];

  return definitions
    .map(({ label, minimum, maximum }) => ({
      label,
      projects: assigned.filter(([, count]) => count >= minimum && count <= maximum)
    }))
    .filter((group) => group.projects.length > 0);
}

function ArtifactTable({ uploads, loaded, total, filtered, readFailed, onRetry, onClearFilters, selectedId, selectedIds, onToggle, onToggleAll, onSelect, hasMore, busy, onLoadMore }: { uploads: UploadSummary[]; loaded: number; total: number; filtered: boolean; readFailed: boolean; onRetry: () => void; onClearFilters: () => void; selectedId?: string; selectedIds: Set<string>; onToggle: (id: string, shiftKey: boolean, additive?: boolean) => void; onToggleAll: () => void; onSelect: (id: string) => void; hasMore: boolean; busy: boolean; onLoadMore: () => Promise<void>; }) {
  const isMobile = useIsMobile();
  const [mobileLimit, setMobileLimit] = useState(50);
  const shown = isMobile ? uploads.slice(0, mobileLimit) : uploads;
  const allSelected = shown.length > 0 && shown.every((upload) => selectedIds.has(upload.id));
  const { copy, copied, failed: copyFailed } = useCopyToClipboard();
  const [copyTarget, setCopyTarget] = useState<UploadSummary>();
  const selectionBox = (upload: UploadSummary) => <input
    type="checkbox" className="size-4 shrink-0 accent-primary" aria-label={`Select ${upload.filename}`}
    checked={selectedIds.has(upload.id)} readOnly
    onClick={(event) => { event.stopPropagation(); onToggle(upload.id, event.shiftKey); }}
  />;
  return <Card className="gap-0 overflow-hidden py-0">
    <div className="flex items-center justify-between border-b px-4 py-3"><h2 className="font-semibold">Files</h2><span className="sr-only" role="status">{copyTarget && copied(copyTarget.id) ? `Link for ${copyTarget.filename} copied.` : ""}</span><span className="text-xs text-muted-foreground">{filtered ? `${countLabel(loaded, "match", "matches")}${hasMore ? " loaded" : ""}` : `${loaded.toLocaleString("en-GB")} of ${total.toLocaleString("en-GB")} loaded`}</span></div>
    {uploads.length === 0 ? <EmptyLibrary busy={busy} readFailed={readFailed} filtered={filtered} total={total} onRetry={onRetry} onClearFilters={onClearFilters} /> : isMobile ? <div className="divide-y" role="list" aria-label="Files">{shown.map((upload) => <article key={upload.id} role="listitem" className="flex items-center gap-2 px-3">{selectionBox(upload)}<button className={`grid min-h-16 min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 py-2 text-left transition-colors hover:bg-muted${selectedId === upload.id ? " bg-secondary" : ""}`} type="button" aria-current={selectedId === upload.id ? "true" : undefined} onClick={(event) => event.shiftKey || event.ctrlKey || event.metaKey ? onToggle(upload.id, event.shiftKey) : onSelect(upload.id)}><span className="grid size-9 shrink-0 place-items-center rounded-md border text-muted-foreground">{upload.kind === "html" ? <FileText /> : <Download />}</span><span className="min-w-0"><strong className="block truncate text-sm">{upload.filename}</strong><small className="mt-1 block truncate text-xs text-muted-foreground">{upload.project ?? "Unassigned"} · {formatBytes(upload.bytes)} · {formatRelativeDate(upload.updatedAt)}</small></span><LifecycleBadge upload={upload} /></button></article>)}{shown.length < uploads.length ? <div className="p-3 text-center"><Button type="button" variant="outline" onClick={() => setMobileLimit((current) => current + 50)}>Show 50 more</Button></div> : null}</div> : <div className="overflow-x-auto"><Table className="a3-select-table"><TableHeader><TableRow><TableHead className="w-10"><input type="checkbox" className="size-4 accent-primary" aria-label="Select all visible files" checked={allSelected} readOnly onClick={() => onToggleAll()} /></TableHead><TableHead>File</TableHead><TableHead>Project</TableHead><TableHead>Lifecycle</TableHead><TableHead>Size</TableHead><TableHead>Updated</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader><TableBody>{uploads.map((upload) => <TableRow key={upload.id} data-state={selectedId === upload.id ? "selected" : undefined} className={`cursor-pointer${selectedId === upload.id ? " shadow-[inset_2px_0_var(--primary)]" : ""}`} onClick={(event) => event.shiftKey || event.ctrlKey || event.metaKey ? onToggle(upload.id, event.shiftKey) : onSelect(upload.id)}><TableCell>{selectionBox(upload)}</TableCell><TableCell className="w-full max-w-0"><button className="flex w-full min-w-0 items-center gap-3 text-left" type="button" onClick={(event) => { event.stopPropagation(); if (event.shiftKey || event.ctrlKey || event.metaKey) onToggle(upload.id, event.shiftKey); else onSelect(upload.id); }}><span className="grid size-8 shrink-0 place-items-center rounded-md border text-muted-foreground">{upload.kind === "html" ? <FileText /> : <Download />}</span><span className="min-w-0"><strong className="block truncate text-sm">{upload.filename}</strong><small className="block truncate font-mono text-xs text-muted-foreground">{shortUrl(upload.url)}</small></span></button></TableCell><TableCell className="max-w-36 truncate text-xs text-muted-foreground">{upload.project ?? "Unassigned"}</TableCell><TableCell><LifecycleBadge upload={upload} /></TableCell><TableCell className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{formatBytes(upload.bytes)}</TableCell><TableCell className="text-xs text-muted-foreground">{formatRelativeDate(upload.updatedAt)}</TableCell><TableCell><div className="flex gap-1"><Button size="icon-sm" variant="ghost" aria-label={`Copy link for ${upload.filename}`} onClick={(event) => { event.stopPropagation(); setCopyTarget(upload); void copy(upload.url, upload.id); }}>{copied(upload.id) ? <Check /> : <Copy />}</Button><Button nativeButton={false} size="icon-sm" variant="ghost" aria-label={`Open ${upload.filename}`} render={<a href={upload.url} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} />}><ExternalLink /></Button></div>{copyFailed && copyTarget?.id === upload.id ? <p role="alert" className="mt-1 w-36 text-xs text-destructive">Could not copy. Open the file to copy its address.</p> : null}</TableCell></TableRow>)}</TableBody></Table></div>}
    {hasMore ? <div className="flex flex-wrap justify-center gap-2 border-t p-3"><Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void onLoadMore()}>{busy ? "Loading…" : "Load more files"}</Button></div> : null}
  </Card>;
}

function FilterCount({ value }: { value: number }) {
  return <span className="tabular-nums text-muted-foreground">{value.toLocaleString("en-GB")}</span>;
}

/** Tells apart loading, a failed read, a library with nothing in it yet, and filters that match nothing. */
function EmptyLibrary({ busy, readFailed, filtered, total, onRetry, onClearFilters }: { busy: boolean; readFailed: boolean; filtered: boolean; total: number; onRetry: () => void; onClearFilters: () => void }) {
  const state = busy ? "loading" : readFailed ? "failed" : filtered || total > 0 ? "no-match" : "first-use";
  const copy = {
    loading: { title: "Loading published files…", detail: "This takes a moment." },
    failed: { title: "Published files could not be loaded", detail: "Your files are safe. Check your connection and try again." },
    "no-match": { title: "No published files match", detail: "Try another search, project, or expiry filter, or clear the filters." },
    "first-use": { title: "Nothing published yet", detail: "Files you publish appear here with their share links." }
  }[state];
  return <div className="grid min-h-72 place-items-center p-8 text-center" role={state === "loading" ? "status" : undefined}>
    <div>
      <h3 className="font-semibold">{copy.title}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{copy.detail}</p>
      {state === "failed" ? <Button type="button" variant="outline" size="sm" className="mt-4" onClick={onRetry}><RefreshCw /> Try again</Button> : null}
      {state === "no-match" && filtered ? <Button type="button" variant="outline" size="sm" className="mt-4" onClick={onClearFilters}>Clear filters</Button> : null}
      {state === "first-use" ? <Button nativeButton={false} size="sm" className="mt-4" render={<Link to="/publisher" preload="intent" />}><Upload /> Publish a file</Button> : null}
    </div>
  </div>;
}

function ArtifactInspector({ upload, busy, knownProjects, replaceInput, onReplace, onChangeProject, onChangeExpiry, onRevoke }: { upload?: UploadSummary; busy: boolean; knownProjects: string[]; replaceInput: RefObject<HTMLInputElement | null>; onReplace: (file: File) => Promise<void>; onChangeProject: (project: string) => Promise<void>; onChangeExpiry: (expiresAt: string | null) => Promise<boolean>; onRevoke: () => Promise<void> }) {
  const [project, setProject] = useState(upload?.project ?? "");
  const currentProject = upload?.project ?? "";
  const { copy, copied, failed: copyFailed } = useCopyToClipboard();
  if (!upload) return <Card className="grid min-h-64 place-items-center p-6 text-center text-sm text-muted-foreground">Select a file to see its details.</Card>;
  const canUpdate = upload.kind === "html";
  const projectChanged = project.trim() !== currentProject && project.trim().length > 0;
  return <Card key={upload.id} className="gap-0 py-0 lg:sticky lg:top-[4.5rem]">
    <div className="border-b p-4"><LifecycleBadge upload={upload} /><h2 className="mt-3 break-words font-semibold">{upload.filename}</h2><p className="mt-1 text-xs text-muted-foreground">{formatBytes(upload.bytes)} · updated <LocalTimestamp value={upload.updatedAt} fallback={formatDateTime(upload.updatedAt)} /></p></div>
    <dl className="grid gap-0"><InspectorDetail label="Share link" value={upload.url} mono /><InspectorDetail label="Content type" value={upload.contentType} /><InspectorDetail label="Identifier" value={upload.id} mono /></dl>
    <div className="grid grid-cols-1 gap-2 border-t p-3 min-[22rem]:grid-cols-2"><Input ref={replaceInput} className="hidden" type="file" accept=".html,.htm,text/html,application/xhtml+xml" onChange={(event) => { const file = event.currentTarget.files?.[0]; if (file) void onReplace(file); }} aria-label="Choose replacement HTML file" tabIndex={-1} /><Button type="button" variant="outline" size="sm" disabled={!canUpdate || busy} onClick={() => replaceInput.current?.click()}><Upload /> Replace file</Button><Button nativeButton={false} variant="outline" size="sm" render={<a href={upload.url} target="_blank" rel="noreferrer" />}><ExternalLink /> Open</Button>{upload.downloadUrl ? <Button nativeButton={false} variant="outline" size="sm" render={<a href={upload.downloadUrl} />}><Download /> Download</Button> : null}<Button type="button" variant="outline" size="sm" onClick={() => void copy(upload.url)}>{copied() ? <><Check /> Copied</> : <><Copy /> Copy link</>}</Button><span className="sr-only" role="status">{copied() ? "Link copied." : ""}</span>{copyFailed ? <p role="alert" className="col-span-full text-xs text-destructive">Could not copy the link. Select it under Share link and copy it manually.</p> : null}</div>
    {canUpdate ? <div className="border-t p-3"><label className="text-xs font-medium" htmlFor="artifact-project">Project</label><div className="mt-2 flex gap-2"><Input id="artifact-project" list="artifact-projects" value={project} onChange={(event) => setProject(event.currentTarget.value)} placeholder="Project name" /><datalist id="artifact-projects">{knownProjects.filter((value) => value !== UNASSIGNED_PROJECT).map((value) => <option key={value} value={value} />)}</datalist><Button type="button" variant="outline" size="sm" disabled={!projectChanged || busy} onClick={() => void onChangeProject(project.trim())}><Folder /> Save</Button></div></div> : <FileExpiryControl upload={upload} busy={busy} onChange={onChangeExpiry} />}
    <div className="border-t border-destructive/30 p-3"><h3 className="text-xs font-semibold text-destructive">Revoke file</h3><p className="mt-1 text-xs text-muted-foreground">Its share link will stop working immediately.</p><AlertDialog><AlertDialogTrigger className="mt-3" render={<Button type="button" variant="destructive-outline" size="sm" disabled={busy} />}><Trash2 /> Revoke…</AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Revoke {upload.filename}?</AlertDialogTitle><AlertDialogDescription>This permanently removes the stored file. Anyone who opens its share link will see a not-found page.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => void onRevoke()}>Revoke file</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog></div>
  </Card>;
}

function FileExpiryControl({ upload, busy, onChange }: { upload: UploadSummary; busy: boolean; onChange: (expiresAt: string | null) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [permanent, setPermanent] = useState(!upload.expiresAt);
  const [expiry, setExpiry] = useState(() => formatDateTimeLocal(upload.expiresAt ? new Date(upload.expiresAt) : addDays(new Date(), 3)));
  const parsedExpiry = new Date(expiry);
  const validExpiry = !Number.isNaN(parsedExpiry.getTime()) && parsedExpiry > new Date();

  function selectDuration(days: number) {
    setPermanent(false);
    setExpiry(formatDateTimeLocal(addDays(new Date(), days)));
  }

  async function save() {
    if (!permanent && !validExpiry) return;
    if (await onChange(permanent ? null : parsedExpiry.toISOString())) setOpen(false);
  }

  return <div className="border-t p-3">
    <div className="flex items-center justify-between gap-3">
      <div><h3 className="text-xs font-medium">File expiry</h3><p className="mt-1 text-xs text-muted-foreground">{upload.expiresAt ? <>{formatTimeRemaining(upload.expiresAt)} left · <LocalTimestamp value={upload.expiresAt} fallback={formatDateTime(upload.expiresAt)} /></> : "Permanent · available until revoked"}</p></div>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setOpen(true)}><CalendarClock /> Change</Button>
    </div>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader><DialogTitle>Change file expiry</DialogTitle><DialogDescription>{upload.filename} {upload.expiresAt ? <>expires <LocalTimestamp value={upload.expiresAt} fallback={formatDateTime(upload.expiresAt)} />.</> : "is permanent."}</DialogDescription></DialogHeader>
        <div className="flex items-center justify-between gap-4 rounded-lg border p-3"><div><label className="text-sm font-medium" htmlFor="file-permanent">Permanent</label><p className="mt-1 text-xs text-muted-foreground">Keep the file until you revoke it.</p></div><Switch id="file-permanent" checked={permanent} onCheckedChange={setPermanent} aria-label="Keep file permanently" /></div>
        <div className={permanent ? "pointer-events-none opacity-40" : ""} aria-disabled={permanent}>
          <p className="mb-2 text-xs font-medium">Keep from now</p>
          <div className="grid grid-cols-3 gap-2">{[1, 3, 7, 14, 30].map((days) => <Button key={days} type="button" variant="outline" size="sm" disabled={permanent} onClick={() => selectDuration(days)}>{countLabel(days, "day")}</Button>)}</div>
          <label className="mt-4 block text-xs font-medium" htmlFor="file-expiry">Exact expiry (your time)</label>
          <Input id="file-expiry" className="mt-2" type="datetime-local" value={expiry} min={formatDateTimeLocal(new Date())} onChange={(event) => { setPermanent(false); setExpiry(event.currentTarget.value); }} disabled={permanent} />
          <p className={`mt-2 text-xs ${validExpiry ? "text-muted-foreground" : "text-destructive"}`}>{validExpiry ? <>New expiry: <LocalTimestamp value={parsedExpiry.toISOString()} fallback={formatDateTime(parsedExpiry.toISOString())} /></> : "Choose a future date and time."}</p>
        </div>
        <DialogFooter><Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button type="button" disabled={busy || (!permanent && !validExpiry)} onClick={() => void save()}>{busy ? "Saving…" : "Change expiry"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}

function InspectorDetail({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return <div className="border-b px-4 py-3 last:border-b-0"><dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">{label}</dt><dd className={`mt-1 break-all text-xs${mono ? " font-mono" : ""}`}>{value}</dd></div>;
}

function LifecycleBadge({ upload }: { upload: UploadSummary }) {
  if (upload.kind === "html") return <Badge variant="secondary">Permanent</Badge>;
  if (!upload.expiresAt) return <Badge variant="secondary">Permanent</Badge>;
  const soon = expiresWithin(upload, 24 * 60 * 60 * 1000);
  return <Badge variant={soon ? "warning" : "outline"}>{formatTimeRemaining(upload.expiresAt)} left</Badge>;
}

function projectCounts(uploads: UploadSummary[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const upload of uploads) {
    const project = upload.project ?? UNASSIGNED_PROJECT;
    counts.set(project, (counts.get(project) ?? 0) + 1);
  }
  return [...counts].sort(([left], [right]) => left === UNASSIGNED_PROJECT ? 1 : right === UNASSIGNED_PROJECT ? -1 : left.localeCompare(right));
}

function summarizeLoaded(uploads: UploadSummary[]): UploadInventorySummary {
  return {
    total: uploads.length,
    activeBytes: uploads.reduce((total, upload) => total + upload.bytes, 0),
    permanent: uploads.filter((upload) => !upload.expiresAt).length,
    temporary: uploads.filter((upload) => Boolean(upload.expiresAt)).length,
    expiringSoon: uploads.filter((upload) => expiresWithin(upload, 24 * 60 * 60 * 1000)).length,
    projects: projectCounts(uploads).map(([project, count]) => ({
      project: project === UNASSIGNED_PROJECT ? null : project,
      count
    }))
  };
}

function expiresWithin(upload: UploadSummary, windowMs: number) {
  if (!upload.expiresAt) return false;
  const remaining = new Date(upload.expiresAt).getTime() - Date.now();
  return remaining > 0 && remaining <= windowMs;
}

async function readPayload<T = unknown>(response: Response, fallback: string): Promise<T> {
  const payload = await response.json().catch(() => undefined) as { message?: unknown } | undefined;
  if (!response.ok) throw new Error(typeof payload?.message === "string" ? payload.message : fallback);
  return payload as T;
}

const LOAD_FAILED = "Published files could not be loaded. Check your connection, then refresh.";
const PROJECT_FAILED = "The project could not be changed. Try again in a moment.";
const EXPIRY_FAILED = "The expiry could not be changed. Try again in a moment.";
const REVOKE_FAILED = "The file could not be revoked. Refresh, then try again.";

/** A server's plain sentence passes through; network, parser, and other technical text becomes `fallback`. */
function errorMessage(error: unknown, fallback: string) {
  return safeErrorMessage(error, fallback);
}

function shortUrl(value: string) {
  const url = new URL(value);
  return `${url.host}${url.pathname.length > 42 ? `${url.pathname.slice(0, 39)}…` : url.pathname}`;
}

function formatBytes(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unit = bytes > 0 ? Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1) : 0;
  return `${unit === 0 ? bytes : (bytes / 1024 ** unit).toFixed(1)} ${units[unit]}`;
}


function formatRelativeDate(value: string) {
  const elapsed = Date.now() - new Date(value).getTime();
  if (elapsed < 60_000) return "Just now";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h ago`;
  return `${Math.floor(elapsed / 86_400_000)}d ago`;
}

function formatTimeRemaining(value: string) {
  const remaining = Math.max(0, new Date(value).getTime() - Date.now());
  if (remaining < 3_600_000) return `${Math.max(1, Math.ceil(remaining / 60_000))}m`;
  if (remaining < 86_400_000) return `${Math.ceil(remaining / 3_600_000)}h`;
  return `${Math.ceil(remaining / 86_400_000)}d`;
}

function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

function formatDateTimeLocal(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
