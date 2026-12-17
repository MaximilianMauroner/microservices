/**
 * YouTube comments for a video, read the way youtube.com's own page reads them: the watch page
 * holds a token for the first page of comments, and each page holds the token for the next. This
 * needs no API key, but YouTube can change or refuse it at any time, so every failure simply means
 * "no comments" and the room shows a link to the video instead.
 */
export type VideoComment = {
  id: string;
  author: string;
  text: string;
  /** As YouTube shows it, e.g. "3.6K". Empty when nobody liked it. */
  likes: string;
  /** As YouTube shows it, e.g. "5 days ago". */
  published: string;
  replies: number;
};
export type CommentPage = { comments: VideoComment[]; next: string | null; total: string | null };
/** Looks up a page of comments: the first page for a video, or the page a `next` token names. */
export type CommentLookup = (videoId: string, page: string | null) => Promise<CommentPage | null>;

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  "Accept-Language": "en",
};
const TIMEOUT_MS = 6000;
const CACHE_MS = 10 * 60_000;
const CACHE_LIMIT = 200;
const FALLBACK_CLIENT_VERSION = "2.20261214.00.00";
/** Tokens grow by about 120 characters a page; this allows a few thousand comments. */
export const MAX_PAGE_TOKEN_LENGTH = 24_000;

type Json = Record<string, unknown>;

/** Every object in `node`, at any depth, for which `match` is true, not looking inside `skip`. */
function findAll(node: unknown, match: (value: Json) => boolean, found: Json[] = [], skip?: string): Json[] {
  if (node && typeof node === "object") {
    if (!Array.isArray(node) && match(node as Json)) found.push(node as Json);
    for (const [key, value] of Object.entries(node)) if (key !== skip) findAll(value, match, found, skip);
  }
  return found;
}
const get = (node: unknown, ...path: string[]): unknown => path.reduce<unknown>((value, key) => (value && typeof value === "object" ? (value as Json)[key] : undefined), node);
const text = (value: unknown) => (typeof value === "string" ? value : "");

function tokenIn(node: unknown): string | null {
  const command = findAll(node, value => typeof get(value, "continuationCommand", "token") === "string")[0];
  return command ? text(get(command, "continuationCommand", "token")) : null;
}

/** Reads the comments, the next page's token and the total count out of one `next` response. */
export function readCommentPage(body: unknown): CommentPage {
  const comments = findAll(body, value => Boolean(value.commentEntityPayload)).map(value => {
    const payload = value.commentEntityPayload as Json;
    return {
      id: text(get(payload, "properties", "commentId")),
      author: text(get(payload, "author", "displayName")),
      text: text(get(payload, "properties", "content", "content")),
      likes: text(get(payload, "toolbar", "likeCountNotliked")).trim(),
      published: text(get(payload, "properties", "publishedTime")),
      replies: Number.parseInt(text(get(payload, "toolbar", "replyCount")).replace(/[^\d]/g, ""), 10) || 0,
    } satisfies VideoComment;
  }).filter(comment => comment.id && comment.text);
  // Each comment thread holds its own token for its replies; the next page's token sits outside them.
  const continuations = findAll(body, value => Boolean(value.continuationItemRenderer), [], "commentThreadRenderer")
    .map(value => tokenIn(value.continuationItemRenderer)).filter(Boolean);
  const header = findAll(body, value => Boolean(value.commentsHeaderRenderer))[0];
  const runs = get(header, "commentsHeaderRenderer", "countText", "runs");
  const total = Array.isArray(runs) ? runs.map(run => text(get(run, "text"))).join("").trim() || null : null;
  return { comments, next: continuations.at(-1) ?? null, total };
}

export function createYouTubeComments(fetcher: typeof fetch = fetch): CommentLookup {
  const cache = new Map<string, { at: number; page: CommentPage }>();
  let clientVersion = FALLBACK_CLIENT_VERSION;

  const next = async (continuation: string): Promise<CommentPage | null> => {
    const response = await fetcher("https://www.youtube.com/youtubei/v1/next?prettyPrint=false", {
      method: "POST",
      headers: { ...HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion, hl: "en" } }, continuation }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
    });
    return response.ok ? readCommentPage(await response.json()) : null;
  };

  const first = async (videoId: string): Promise<CommentPage | null> => {
    const response = await fetcher(`https://www.youtube.com/watch?v=${videoId}&hl=en`, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
    if (!response.ok) return null;
    const html = await response.text();
    clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1] ?? clientVersion;
    const json = html.match(/var ytInitialData = (\{.*?\});<\/script>/s)?.[1];
    if (!json) return null;
    const section = findAll(JSON.parse(json), value => get(value, "itemSectionRenderer", "sectionIdentifier") === "comment-item-section")[0];
    const token = tokenIn(section);
    // No token means comments are off for this video.
    return token ? next(token) : { comments: [], next: null, total: null };
  };

  return async (videoId, page) => {
    const key = `${videoId}:${page ?? ""}`;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.page;
    const result = await (page ? next(page) : first(videoId)).catch(() => null);
    if (result) {
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: Date.now(), page: result });
    }
    return result;
  };
}
