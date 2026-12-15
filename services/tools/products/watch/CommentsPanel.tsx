import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, MessageSquareText, Pencil, ThumbsUp, X } from "lucide-react";
import { request } from "./client.js";
import type { CommentPage, VideoComment } from "./comments.js";

const AUTO_OPEN_KEY = "watch-together:end-comments";

/** Whether comments open by themselves at the end of a video, kept per device. On unless turned off. */
export function useEndComments() {
  const [enabled, setEnabled] = useState(() => {
    try { return window.localStorage.getItem(AUTO_OPEN_KEY) !== "off"; } catch { return true; }
  });
  const set = useCallback((value: boolean) => {
    try { window.localStorage.setItem(AUTO_OPEN_KEY, value ? "on" : "off"); } catch { /* storage unavailable */ }
    setEnabled(value);
  }, []);
  return [enabled, set] as const;
}

const PLACEMENT = {
  float: "absolute z-30 top-3 right-3 bottom-24 sm:bottom-20 w-[min(20rem,calc(100%-1.5rem))] rounded-2xl bg-black/80 shadow-2xl ring-1 ring-white/15 backdrop-blur-md",
  fill: "absolute z-30 inset-0 bg-zinc-950",
  inline: "relative mx-3 mt-3 h-[min(60dvh,34rem)] rounded-2xl bg-zinc-950 shadow-lg ring-1 ring-white/10",
} as const;

type Loaded = { comments: VideoComment[]; next: string | null; total: string | null; unavailable: boolean };

/**
 * The video's YouTube comments in a panel over the player, so they work in full screen too. More
 * load as you scroll. Clicks and scrolling stay inside, so the video keeps playing undisturbed.
 */
export function CommentsPanel({ token, videoId, title, autoOpen, onAutoOpen, onClose, onWrite, placement = "float" }: {
  token: string;
  videoId: string;
  title: string;
  autoOpen: boolean;
  onAutoOpen(value: boolean): void;
  onClose(): void;
  /** Opens the message bar, so the room can talk about the video while reading. */
  onWrite?: () => void;
  /**
   * Floats at the player's side; fills the player when nothing else is on screen; or sits as a
   * card below the video on phones, where a 16:9 player is too short to read over.
   */
  placement?: "float" | "fill" | "inline";
}) {
  const [state, setState] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const sentinel = useRef<HTMLLIElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const busy = useRef(false);

  const load = useCallback(async (page: string | null) => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      // Later pages travel in the body: their tokens outgrow what a URL can carry.
      const path = `/${encodeURIComponent(token)}/comments`;
      const found = await request<CommentPage & { unavailable?: boolean }>(page
        ? path
        : `${path}?video=${encodeURIComponent(videoId)}`, page ? { method: "POST", body: JSON.stringify({ video: videoId, page }) } : {});
      setFailed(false);
      setState(previous => {
        const seen = new Set(previous?.comments.map(comment => comment.id));
        return {
          comments: [...(page ? previous?.comments ?? [] : []), ...found.comments.filter(comment => !seen.has(comment.id))],
          next: found.next,
          total: found.total ?? previous?.total ?? null,
          unavailable: Boolean(found.unavailable) && !page,
        };
      });
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [token, videoId]);

  useEffect(() => {
    setState(null);
    void load(null);
  }, [load]);

  // Loads the next page as the end of the list scrolls into view.
  const next = state?.next ?? null;
  useEffect(() => {
    const element = sentinel.current;
    if (!element || !next) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) void load(next); }, { root: panel.current, rootMargin: "400px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [next, load]);

  useEffect(() => {
    // Runs before other Escape handlers, so one press closes only this panel and keeps full screen.
    // Escape inside a text field belongs to that field.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if ((event.target as Element | null)?.closest?.("input:not([type=checkbox]), textarea")) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [onClose]);

  const youtube = `https://www.youtube.com/watch?v=${videoId}`;
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  return (
    <div
      role="dialog"
      aria-label="YouTube comments"
      data-own-keys
      className={`watch-call-pop flex flex-col overflow-hidden text-white ${PLACEMENT[placement]}`}
      onClick={stop} onPointerDown={stop} onDoubleClick={stop} onWheel={stop} onTouchStart={stop}
    >
      <header className="flex items-start gap-2 border-b border-white/10 px-3.5 py-2.5">
        <MessageSquareText className="mt-0.5 size-4 shrink-0 text-white/70" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Comments{state?.total ? <span className="font-normal text-white/60"> · {state.total.replace(/\s*Comments?$/i, "")}</span> : null}</p>
          <p className="truncate text-[11px] text-white/55" title={title}>{title}</p>
        </div>
        <a href={youtube} target="_blank" rel="noreferrer" className="rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white" aria-label="Open on YouTube" title="Open on YouTube"><ExternalLink className="size-4" /></a>
        <button type="button" onClick={onClose} className="rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white" aria-label="Close comments"><X className="size-4" /></button>
      </header>
      <div ref={panel} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-2 [scrollbar-width:thin]">
        {state?.unavailable || (failed && !state) ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-white/70">
            <p>{failed ? "The comments could not be loaded." : "YouTube didn't share the comments for this video right now."}</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => void load(null)} className="rounded-full bg-white/15 px-3 py-1.5 text-xs hover:bg-white/25">Try again</button>
              <a href={youtube} target="_blank" rel="noreferrer" className="rounded-full bg-white/15 px-3 py-1.5 text-xs hover:bg-white/25">Open on YouTube</a>
            </div>
          </div>
        ) : state && !state.comments.length && !loading ? (
          <p className="p-4 text-center text-sm text-white/60">No comments on this video.</p>
        ) : (
          <ol className="grid gap-3.5">
            {state?.comments.map(comment => <Comment key={comment.id} comment={comment} videoId={videoId} />)}
            <li ref={sentinel} className="flex justify-center py-2 text-white/50">
              {loading ? <Loader2 className="size-4 animate-spin" aria-label="Loading comments" /> : failed ? (
                <button type="button" onClick={() => void load(next)} className="text-xs underline">Load more</button>
              ) : !next && state ? <span className="text-[11px]">That's all</span> : null}
            </li>
          </ol>
        )}
      </div>
      {onWrite ? (
        <button type="button" onClick={onWrite}
          className="mx-3.5 my-2 flex items-center justify-center gap-2 rounded-full bg-white/15 px-3 py-2 text-xs font-medium hover:bg-white/25">
          <Pencil className="size-3.5" /> Write in the room chat <kbd className="rounded border border-white/25 px-1 text-[10px] text-white/70 pointer-coarse:hidden">Enter</kbd>
        </button>
      ) : null}
      <label className="flex cursor-pointer items-center gap-2 border-t border-white/10 px-3.5 py-2 text-[11px] text-white/70">
        <input type="checkbox" className="accent-white" checked={autoOpen} onChange={event => onAutoOpen(event.target.checked)} />
        Offer comments near the end of each video
      </label>
    </div>
  );
}

function Comment({ comment, videoId }: { comment: VideoComment; videoId: string }) {
  const [open, setOpen] = useState(false);
  const long = comment.text.length > 280 || comment.text.split("\n").length > 5;
  return (
    <li className="text-[13px] leading-snug">
      <p className="flex items-baseline gap-1.5 text-[11px] text-white/55">
        <span className="font-semibold text-white/85">{comment.author}</span>
        <span>{comment.published}</span>
      </p>
      <p className={`mt-0.5 break-words whitespace-pre-wrap text-white/90 ${long && !open ? "line-clamp-5" : ""}`}>{comment.text}</p>
      {long ? <button type="button" onClick={() => setOpen(value => !value)} className="mt-0.5 text-[11px] font-medium text-white/60 hover:text-white">{open ? "Show less" : "Read more"}</button> : null}
      <p className="mt-1 flex items-center gap-3 text-[11px] text-white/55">
        {comment.likes ? <span className="flex items-center gap-1"><ThumbsUp className="size-3" /> {comment.likes}</span> : null}
        {comment.replies ? (
          <a href={`https://www.youtube.com/watch?v=${videoId}&lc=${encodeURIComponent(comment.id)}`} target="_blank" rel="noreferrer" className="hover:text-white hover:underline">
            {comment.replies === 1 ? "1 reply" : `${comment.replies} replies`}
          </a>
        ) : null}
      </p>
    </li>
  );
}
