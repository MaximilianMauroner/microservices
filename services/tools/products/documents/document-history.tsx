import { documentRequest } from "./transport.js";
import { ShareError, type CheckpointSummary, type CheckpointComparison } from "./types.js";
import { countLabel } from "../../platform/ui/lib/count-label.js";
import { diffRowSteps, type DiffRow } from "./checkpoint-diff.js";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

/** Longest uninterrupted stretch of comparing, so typing and scrolling never wait for it. */
const DIFF_SLICE_MS = 10;
/** Up to here showing every row at once is quickest. Longer lists would block the page, so they grow. */
const MAX_ROWS_AT_ONCE = 2000;
const ROWS_PER_GROUP = 100;
const FIRST_GROUPS = 4;
/** Aim for one step of adding rows, layout included: short enough to stay responsive, few enough waits. */
const ROWS_STEP_MS = 80;

/**
 * Viewer-local, matching LocalTimestamp. Checkpoint labels render inside
 * <option>, which only takes text, so the component itself cannot be used.
 */
const checkpointTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "short",
});

export function checkpointLabel(checkpoint: CheckpointSummary): string {
  const created = checkpointTimeFormatter.format(checkpoint.createdAt);
  return `${created} · ${checkpoint.createdBy} · ${countLabel(checkpoint.charCount, "character")}`;
}

/** Owns checkpoint creation, comparison selection, menus, dialog, and focus. */
export function useDocumentHistory({
  token,
  createdBy,
  canCreateCheckpoint,
  checkpoints,
  onCheckpoint,
}: {
  token: string;
  createdBy: string;
  canCreateCheckpoint: boolean;
  checkpoints: CheckpointSummary[];
  onCheckpoint: (checkpoint: CheckpointSummary) => void;
}) {
  const [checkpointStatus, setCheckpointStatus] = useState("Save as checkpoint");
  const [isSavingCheckpoint, setIsSavingCheckpoint] = useState(false);
  const [isComparing, setIsComparing] = useState(false);
  const [menuPlacement, setMenuPlacement] = useState<
    "desktop" | "mobile" | null
  >(null);
  const [olderId, setOlderId] = useState<string | null>(null);
  const [newerId, setNewerId] = useState<string | null>(null);
  const desktopControlRef = useRef<HTMLDivElement>(null);
  const mobileControlRef = useRef<HTMLDivElement>(null);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(statusTimer.current), []);
  const comparisonOpenerRef = useRef<HTMLElement | null>(null);
  const [comparison, setComparison] = useState<CheckpointComparison>();
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  useEffect(() => {
    setComparison(undefined);
    setComparisonError(null);
    if (!isComparing || !olderId || !newerId || olderId === newerId) return;
    const abort = new AbortController();
    void documentRequest<CheckpointComparison>(token, `/checkpoints/compare?olderId=${encodeURIComponent(olderId)}&newerId=${encodeURIComponent(newerId)}`, undefined, abort.signal)
      .then(setComparison).catch((error: unknown) => {
        if (abort.signal.aborted) return;
        setComparisonError(error instanceof ShareError ? error.message : "The changes could not be loaded. Close this and try again.");
      });
    return () => abort.abort();
  }, [isComparing, olderId, newerId, token]);

  useEffect(() => {
    if (!checkpoints || checkpoints.length < 2) {
      return;
    }
    const availableIds = new Set(checkpoints.map((checkpoint) => checkpoint._id));
    if (!newerId || !availableIds.has(newerId)) {
      setNewerId(checkpoints[0]?._id ?? null);
    }
    if (!olderId || !availableIds.has(olderId)) {
      setOlderId(checkpoints[1]?._id ?? null);
    }
  }, [checkpoints, newerId, olderId]);

  useEffect(() => {
    if (menuPlacement === null) {
      return;
    }
    const controlRef =
      menuPlacement === "desktop" ? desktopControlRef : mobileControlRef;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !controlRef.current?.contains(target)) {
        setMenuPlacement(null);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      setMenuPlacement(null);
      controlRef.current
        ?.querySelector<HTMLButtonElement>(".history-trigger")
        ?.focus();
    };
    window.addEventListener("pointerdown", closeOnOutsidePointer);
    window.addEventListener("keydown", closeOnEscape);
    const frame = window.requestAnimationFrame(() => {
      controlRef.current
        ?.querySelector<HTMLButtonElement>(".action-menu button:not(:disabled)")
        ?.focus();
    });
    return () => {
      window.removeEventListener("pointerdown", closeOnOutsidePointer);
      window.removeEventListener("keydown", closeOnEscape);
      window.cancelAnimationFrame(frame);
    };
  }, [menuPlacement]);

  const handleSaveCheckpoint = async () => {
    if (!canCreateCheckpoint) {
      return;
    }
    setIsSavingCheckpoint(true);
    setCheckpointStatus("Saving…");
    try {
      onCheckpoint(await documentRequest<CheckpointSummary>(token, "/checkpoints", { createdBy }));
      setCheckpointStatus("Saved");
      clearTimeout(statusTimer.current);
      statusTimer.current = setTimeout(() => setCheckpointStatus("Save as checkpoint"), 1600);
    } catch (caught) {
      setCheckpointStatus(
        caught instanceof ShareError && caught.data.code === "CHECKPOINT_LIMIT_REACHED"
          ? "Checkpoint limit reached"
          : "Couldn’t save. Try again",
      );
    } finally {
      setIsSavingCheckpoint(false);
    }
  };

  const openComparison = (placement: "desktop" | "mobile") => {
    const controlRef =
      placement === "desktop" ? desktopControlRef : mobileControlRef;
    comparisonOpenerRef.current =
      controlRef.current?.querySelector<HTMLElement>(".history-trigger") ??
      null;
    setMenuPlacement(null);
    setIsComparing(true);
  };

  const closeComparison = useCallback(() => {
    setIsComparing(false);
    window.requestAnimationFrame(() => {
      const storedOpener = comparisonOpenerRef.current;
      const visibleHistoryTrigger = [
        desktopControlRef.current,
        mobileControlRef.current,
      ]
        .map((control) =>
          control?.querySelector<HTMLElement>(".history-trigger"),
        )
        .find(
          (trigger): trigger is HTMLElement =>
            trigger != null && trigger.offsetParent !== null,
        );
      const focusTarget =
        storedOpener !== null && storedOpener.offsetParent !== null
          ? storedOpener
          : visibleHistoryTrigger;
      focusTarget?.focus();
      comparisonOpenerRef.current = null;
    });
  }, []);

  const renderControl = (placement: "desktop" | "mobile") => {
    const isOpen = menuPlacement === placement;
    const ref = placement === "desktop" ? desktopControlRef : mobileControlRef;
    return (
      <div className={`history-control history-control-${placement}`} ref={ref}>
        <button
          className="history-trigger"
          type="button"
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-controls={`${placement}-history-menu`}
          onClick={() => setMenuPlacement(isOpen ? null : placement)}
        >
          History{checkpoints?.length ? ` · ${checkpoints.length}` : ""}
        </button>
        {isOpen ? (
          <div
            id={`${placement}-history-menu`}
            className="action-menu history-menu"
            role="menu"
            aria-label="Document history"
          >
            <p role="presentation">Document history</p>
            <button
              type="button"
              role="menuitem"
              onClick={() => void handleSaveCheckpoint()}
              disabled={isSavingCheckpoint || !canCreateCheckpoint}
            >
              {checkpointStatus}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => openComparison(placement)}
              disabled={!checkpoints || checkpoints.length < 2}
            >
              Compare checkpoints
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  return {
    renderControl,
    dialog:
      isComparing && checkpoints ? (
        <CheckpointCompareDialog
          checkpoints={checkpoints}
          olderId={olderId}
          newerId={newerId}
          comparison={comparison}
          error={comparisonError}
          onOlderChange={setOlderId}
          onNewerChange={setNewerId}
          onClose={closeComparison}
        />
      ) : null,
  };
}

function CheckpointCompareDialog({
  checkpoints,
  olderId,
  newerId,
  comparison,
  error,
  onOlderChange,
  onNewerChange,
  onClose,
}: {
  checkpoints: CheckpointSummary[];
  olderId: string | null;
  newerId: string | null;
  comparison: CheckpointComparison | undefined;
  error: string | null;
  onOlderChange: (id: string) => void;
  onNewerChange: (id: string) => void;
  onClose: () => void;
}) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const backdrop = backdropRef.current;
    const shell = backdrop?.parentElement;
    const isolatedSiblings = shell
      ? Array.from(shell.children)
          .filter(
            (element): element is HTMLElement =>
              element instanceof HTMLElement && element !== backdrop,
          )
          .map((element) => ({
            element,
            wasInert: element.hasAttribute("inert"),
            ariaHidden: element.getAttribute("aria-hidden"),
          }))
      : [];
    for (const { element } of isolatedSiblings) {
      element.setAttribute("inert", "");
      element.setAttribute("aria-hidden", "true");
    }
    closeButtonRef.current?.focus();

    const containFocus = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.offsetParent !== null);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) {
        event.preventDefault();
        return;
      }
      const activeElement = window.document.activeElement;
      if (!dialogRef.current?.contains(activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.document.addEventListener("keydown", containFocus, true);
    return () => {
      window.document.removeEventListener("keydown", containFocus, true);
      for (const { element, wasInert, ariaHidden } of isolatedSiblings) {
        if (!wasInert) {
          element.removeAttribute("inert");
        }
        if (ariaHidden === null) {
          element.removeAttribute("aria-hidden");
        } else {
          element.setAttribute("aria-hidden", ariaHidden);
        }
      }
    };
  }, [onClose]);

  return (
    <div className="checkpoint-backdrop" role="presentation" ref={backdropRef}>
      <section
        className="checkpoint-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="checkpoint-dialog-title"
        ref={dialogRef}
      >
        <header className="checkpoint-dialog-header">
          <div>
            <p className="eyebrow">Document history</p>
            <h2 id="checkpoint-dialog-title">Compare checkpoints</h2>
          </div>
          <button
            className="dialog-close"
            type="button"
            onClick={onClose}
            ref={closeButtonRef}
          >
            Close
          </button>
        </header>

        <div className="checkpoint-selectors">
          <label>
            Older
            <select
              value={olderId ?? ""}
              onChange={(event) =>
                onOlderChange(event.target.value as string)
              }
            >
              {checkpoints.map((checkpoint) => (
                <option key={checkpoint._id} value={checkpoint._id}>
                  {checkpointLabel(checkpoint)}
                </option>
              ))}
            </select>
          </label>
          <span className="compare-arrow" aria-hidden="true">→</span>
          <label>
            Newer
            <select
              value={newerId ?? ""}
              onChange={(event) =>
                onNewerChange(event.target.value as string)
              }
            >
              {checkpoints.map((checkpoint) => (
                <option key={checkpoint._id} value={checkpoint._id}>
                  {checkpointLabel(checkpoint)}
                </option>
              ))}
            </select>
          </label>
        </div>

        {error ? <div className="diff-status" role="alert">{error}</div> : olderId === newerId ? (
          <div className="diff-status">Choose two different checkpoints.</div>
        ) : comparison === undefined ? (
          <div className="diff-status">Loading changes…</div>
        ) : (
          <CheckpointDiff comparison={comparison} />
        )}
      </section>
    </div>
  );
}

/** Runs the steps in short slices with the page free in between. Returns a function that abandons them. */
function runInSlices<Result>(steps: Generator<void, Result>, onDone: (result: Result) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const runSlice = () => {
    const end = performance.now() + DIFF_SLICE_MS;
    do {
      const step = steps.next();
      if (step.done) {
        onDone(step.value);
        return;
      }
    } while (performance.now() < end);
    timer = setTimeout(runSlice);
  };
  runSlice();
  return () => clearTimeout(timer);
}

function CheckpointDiff({ comparison }: { comparison: CheckpointComparison }) {
  const [rows, setRows] = useState<DiffRow[]>();
  useEffect(() => {
    setRows(undefined);
    return runInSlices(diffRowSteps(comparison.older.markdown, comparison.newer.markdown), setRows);
  }, [comparison]);

  return rows ? <DiffTable rows={rows} /> : <div className="diff-status">Loading changes…</div>;
}

function DiffTable({ rows }: { rows: DiffRow[] }) {
  const groupCount = Math.ceil(rows.length / ROWS_PER_GROUP);
  // The first rows of a long list paint at once. Every frame then adds as many as this device can lay out in time.
  const firstGroups = rows.length <= MAX_ROWS_AT_ONCE ? groupCount : FIRST_GROUPS;
  const [shownGroups, setShownGroups] = useState(firstGroups);
  useEffect(() => {
    let shown = firstGroups;
    let step = FIRST_GROUPS;
    let previous: number | undefined;
    let frame = 0;
    const addRows = (now: number) => {
      if (previous !== undefined) {
        const fitting = Math.floor(step * ROWS_STEP_MS / (now - previous));
        step = Math.max(FIRST_GROUPS, Math.min(step * 2, fitting));
      }
      previous = now;
      shown += step;
      flushSync(() => setShownGroups(shown));
      if (shown < groupCount) frame = requestAnimationFrame(addRows);
    };
    if (shown < groupCount) frame = requestAnimationFrame(addRows);
    return () => cancelAnimationFrame(frame);
  }, [firstGroups, groupCount]);
  const [additions, removals] = useMemo(() => [
    rows.filter((row) => row.kind === "added").length,
    rows.filter((row) => row.kind === "removed").length,
  ] as const, [rows]);

  return (
    <div className="diff-shell">
      <div className="diff-summary">
        <span className="diff-added">+{countLabel(additions, "line")}</span>
        <span className="diff-removed">−{countLabel(removals, "line")}</span>
      </div>
      <div
        className="diff-table"
        role="table"
        aria-label="Checkpoint changes"
        aria-rowcount={rows.length}
        aria-busy={shownGroups < groupCount}
      >
        {rows.length === 0 ? (
          <div className="diff-status">No changes between these checkpoints.</div>
        ) : (
          Array.from({ length: Math.min(shownGroups, groupCount) }, (_, group) => (
            <DiffRowGroup key={group} rows={rows} group={group} />
          ))
        )}
      </div>
    </div>
  );
}

const DiffRowGroup = memo(function DiffRowGroup({ rows, group }: { rows: DiffRow[]; group: number }) {
  const start = group * ROWS_PER_GROUP;
  return (
    <div role="rowgroup">
      {rows.slice(start, start + ROWS_PER_GROUP).map((row, index) => (
        <div className={`diff-row diff-row-${row.kind}`} role="row" key={index}>
          <span className="diff-line-number" role="cell">{row.oldLine ?? ""}</span>
          <span className="diff-line-number" role="cell">{row.newLine ?? ""}</span>
          <span className="diff-marker" role="cell">
            {row.kind === "added" ? "+" : row.kind === "removed" ? "−" : " "}
          </span>
          <code role="cell">{row.value || " "}</code>
        </div>
      ))}
    </div>
  );
});
