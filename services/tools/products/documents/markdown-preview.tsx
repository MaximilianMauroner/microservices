import { memo, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkPreserveExtraBlankLines } from "./markdown.js";
import { createPreviewSchedule } from "./preview-schedule.js";

const components: Components = {
  table: ({ node: _node, children, ...props }) => (
    <div className="markdown-table-scroll" role="region" aria-label="Table" tabIndex={0}>
      <table {...props}>{children}</table>
    </div>
  ),
};
const remarkPlugins = [remarkGfm, remarkPreserveExtraBlankLines];

/** Parses outside React, because React cannot interrupt a parse and would repeat it when a key arrives. */
export function parsePreview(source: string) {
  const startedAt = performance.now();
  const content = ReactMarkdown({ remarkPlugins, components, children: source });
  return { source, content, cost: performance.now() - startedAt };
}

/**
 * Preview of a document that is being edited. It follows shortly after the source, so parsing does not delay typing.
 * Printing always uses the current text. `shownSource` tells the pane scrolling which text the preview displays.
 */
export const MarkdownPreview = memo(function MarkdownPreview({ source, readSource, shownSource, onCaughtUp }: {
  source: string;
  readSource: () => string;
  shownSource: RefObject<string | null>;
  onCaughtUp: () => void;
}) {
  const [shown, setShown] = useState(() => parsePreview(source));
  const [firstCost] = useState(shown.cost);
  const schedule = useMemo(() => createPreviewSchedule(() => {
    const next = parsePreview(readSource());
    startTransition(() => setShown(next));
  }, firstCost), [readSource, firstCost]);

  useEffect(() => {
    if (source !== shown.source) schedule.changed();
  }, [source, shown, schedule]);

  useLayoutEffect(() => {
    shownSource.current = shown.source;
    onCaughtUp();
    return () => { shownSource.current = null; };
  }, [shown, shownSource, onCaughtUp]);

  const latest = useRef(shown);
  useEffect(() => { latest.current = shown; }, [shown]);
  useEffect(() => {
    const showCurrentText = () => {
      const current = readSource();
      if (latest.current.source !== current) flushSync(() => setShown(parsePreview(current)));
    };
    window.addEventListener("beforeprint", showCurrentText);
    return () => {
      window.removeEventListener("beforeprint", showCurrentText);
      schedule.cancel();
    };
  }, [readSource, schedule]);

  return shown.content;
});
