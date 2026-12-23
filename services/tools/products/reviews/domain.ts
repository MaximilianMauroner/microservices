/** What an agent wants judged. Each type has its own answers, so one fixed verdict list never has to fit every question. */
export const REVIEW_ITEM_TYPES = ["approve", "choice", "rate", "text"] as const;
export type ReviewItemType = (typeof REVIEW_ITEM_TYPES)[number];

/**
 * `open` waits for answers, `sent` waits for delivery, `delivered` waits for the agent to report back.
 * Nothing in an open round reaches an agent, because its answers are still drafts.
 */
export const REVIEW_STATES = ["open", "sent", "delivered", "done", "cancelled"] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];

export type ReviewOption = Readonly<{ id: string; label: string; effect?: string }>;

/** `picks` holds option ids. A comment without a pick is feedback, never an approval. */
export type ReviewAnswer = Readonly<{ picks: readonly string[]; score?: number; comment: string }>;

export type ReviewItem = Readonly<{
  id: string;
  type: ReviewItemType;
  title: string;
  body: string;
  link?: string;
  hasImage: boolean;
  options: readonly ReviewOption[];
  multiple: boolean;
  recommended?: string;
  /** What the agent changed since the previous round. */
  changed: string;
  answer?: ReviewAnswer;
  /** What the agent did with the answer. */
  outcome: string;
}>;

export type ReviewRoundSummary = Readonly<{
  id: string;
  key: string;
  round: number;
  project: string;
  title: string;
  blocking: boolean;
  state: ReviewState;
  itemCount: number;
  answeredCount: number;
  createdAt: string;
  sentAt?: string;
  closedAt?: string;
}>;

export type ReviewRound = ReviewRoundSummary & Readonly<{
  thread: string;
  context: string;
  /** What the agent does once the answers arrive. */
  next: string;
  ifUnanswered: string;
  link?: string;
  note: string;
  items: readonly ReviewItem[];
}>;

/** The previous round's answers by item id, so a new round shows what was said last time. */
export type ReviewHistory = Readonly<Record<string, Readonly<{ round: number; type: ReviewItemType; options: readonly ReviewOption[]; answer: ReviewAnswer }>>>;

export type ReviewImage = Readonly<{ contentType: string; bytes: Uint8Array }>;
export type ReviewItemInput = Omit<ReviewItem, "hasImage" | "answer" | "outcome"> & Readonly<{ image?: ReviewImage }>;
export type ReviewRoundInput = Readonly<{
  key: string; project: string; thread: string; title: string; context: string; next: string; ifUnanswered: string;
  link?: string; blocking: boolean; items: readonly ReviewItemInput[];
}>;

export class ReviewInputError extends Error {}
/** The round changed state, so the request no longer applies to it. */
export class ReviewConflict extends Error {}

export const MAX_ITEMS = 30;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const STUCK_AFTER_MS = 24 * 60 * 60 * 1000;
/** Offered on every item: the question goes back to the agent and counts as unanswered. */
export const NEEDS_CONTEXT = "context";
export const NONE_OF_THESE = "none";

const RATE_OPTIONS: readonly ReviewOption[] = [{ id: "keep", label: "Keep" }, { id: "change", label: "Change" }, { id: "drop", label: "Drop" }];

export function parseReviewRound(value: unknown): ReviewRoundInput {
  const input = record(value, "The round");
  const key = text(input.key, "key", 200);
  if (!/^[A-Za-z0-9][A-Za-z0-9:._/#-]*$/.test(key)) throw new ReviewInputError("key may use letters, digits and : . _ / # - only, such as my-app:release-4:screens.");
  const project = text(input.project, "project", 80);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(project)) throw new ReviewInputError("project must be the repository name in lowercase, such as my-app.");
  if (!Array.isArray(input.items) || !input.items.length) throw new ReviewInputError("items needs at least one item.");
  if (input.items.length > MAX_ITEMS) throw new ReviewInputError(`A round holds up to ${MAX_ITEMS} items.`);
  const items = input.items.map(parseItem);
  if (new Set(items.map((item) => item.id)).size !== items.length) throw new ReviewInputError("Each item needs its own id.");
  const link = webAddress(input.link, "link");
  return {
    key, project, thread: threadId(input.thread), title: text(input.title, "title", 200), context: optionalText(input.context, "context", 4000),
    next: text(input.next, "next (what you will do with the answers)", 1000),
    ifUnanswered: text(input.ifUnanswered, "ifUnanswered (what happens without an answer)", 1000),
    ...(link ? { link } : {}), blocking: input.blocking === true, items
  };
}

function parseItem(value: unknown, index: number): ReviewItemInput {
  const where = `items[${index}]`;
  const input = record(value, where);
  const id = text(input.id, `${where}.id`, 64);
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new ReviewInputError(`${where}.id may use lowercase letters, digits, hyphens and underscores. Keep it the same in every round.`);
  if (!REVIEW_ITEM_TYPES.includes(input.type as ReviewItemType)) throw new ReviewInputError(`${where}.type must be one of ${REVIEW_ITEM_TYPES.join(", ")}.`);
  const type = input.type as ReviewItemType;
  const options = parseOptions(type, input, where);
  const recommended = optionalText(input.recommended, `${where}.recommended`, 64);
  if (recommended && !options.some((option) => option.id === recommended)) throw new ReviewInputError(`${where}.recommended must be the id of one of its options.`);
  const link = webAddress(input.link, `${where}.link`);
  const image = parseImage(input.image, where);
  return {
    id, type, title: text(input.title, `${where}.title`, 300), body: optionalText(input.body, `${where}.body`, 4000), options,
    multiple: type === "choice" && input.multiple === true, changed: optionalText(input.changed, `${where}.changed`, 1000),
    ...(recommended ? { recommended } : {}), ...(link ? { link } : {}), ...(image ? { image } : {})
  };
}

function parseOptions(type: ReviewItemType, input: Record<string, unknown>, where: string): readonly ReviewOption[] {
  if (type === "text") return [];
  if (type === "rate") return RATE_OPTIONS;
  if (type === "approve") return [
    { id: "approve", label: "Approve", effect: text(input.approve, `${where}.approve (what approving does)`, 300) },
    { id: "change", label: "Change", effect: "Goes back to the agent with your comment." },
    { id: "reject", label: "Reject", effect: text(input.reject, `${where}.reject (what rejecting does)`, 300) }
  ];
  if (!Array.isArray(input.options) || input.options.length < 2 || input.options.length > 12) throw new ReviewInputError(`${where}.options needs 2 to 12 options.`);
  const options = input.options.map((value, index) => {
    const option = record(value, `${where}.options[${index}]`);
    const id = text(option.id, `${where}.options[${index}].id`, 64);
    if (id === NONE_OF_THESE || id === NEEDS_CONTEXT) throw new ReviewInputError(`${where}: every choice already offers "${id}", so an option cannot use that id.`);
    const effect = optionalText(option.effect, `${where}.options[${index}].effect`, 300);
    return { id, label: text(option.label, `${where}.options[${index}].label`, 200), ...(effect ? { effect } : {}) };
  });
  if (new Set(options.map((option) => option.id)).size !== options.length) throw new ReviewInputError(`${where}: each option needs its own id.`);
  return options;
}

/** Checks a draft answer against its item. Returns undefined when the draft is empty, which clears the answer. */
export function parseReviewAnswer(item: Pick<ReviewItem, "type" | "options" | "multiple">, value: unknown): ReviewAnswer | undefined {
  const input = record(value, "The answer");
  const comment = optionalText(input.comment, "The comment", 4000);
  if (!Array.isArray(input.picks) || !input.picks.every((pick) => typeof pick === "string")) throw new ReviewInputError("The answer is not valid.");
  const picks = [...new Set(input.picks as string[])];
  const allowed = new Set([...item.options.map((option) => option.id), NEEDS_CONTEXT, ...(item.type === "choice" ? [NONE_OF_THESE] : [])]);
  if (picks.some((pick) => !allowed.has(pick))) throw new ReviewInputError("This answer is not one of the options.");
  if (picks.length > 1 && (!item.multiple || picks.includes(NEEDS_CONTEXT) || picks.includes(NONE_OF_THESE))) throw new ReviewInputError("Choose one answer.");
  if (input.score !== undefined && (item.type !== "rate" || !Number.isInteger(input.score) || (input.score as number) < 1 || (input.score as number) > 10)) throw new ReviewInputError("A score is a whole number from 1 to 10.");
  if (!picks.length && input.score === undefined && !comment) return undefined;
  return { picks, comment, ...(input.score === undefined ? {} : { score: input.score as number }) };
}

/** Why a round cannot be sent yet, by item id. "Change" without a comment tells the agent nothing. */
export function sendProblems(items: readonly Pick<ReviewItem, "id" | "answer">[]): Readonly<Record<string, string>> {
  return Object.fromEntries(items.filter((item) => item.answer?.picks.includes("change") && !item.answer.comment).map((item) => [item.id, "Say what to change."]));
}

export function isStuck(round: Pick<ReviewRoundSummary, "state" | "sentAt">, now: number) {
  return (round.state === "sent" || round.state === "delivered") && round.sentAt !== undefined && now - Date.parse(round.sentAt) > STUCK_AFTER_MS;
}

export function answerLabel(item: Pick<ReviewItem, "options">, answer: ReviewAnswer): string {
  const names = answer.picks.map((pick) => pick === NEEDS_CONTEXT ? "Needs more context" : pick === NONE_OF_THESE ? "None of these" : item.options.find((option) => option.id === pick)?.label ?? pick);
  return [names.join(", "), answer.score === undefined ? "" : `${answer.score}/10`].filter(Boolean).join(" · ");
}

/** Copies to `target` only what changed between two versions of another item's answer. A comment of its own stays. */
export function withChange(target: ReviewAnswer, before: ReviewAnswer, after: ReviewAnswer): ReviewAnswer {
  const { score, ...rest } = target;
  const nextScore = before.score === after.score ? score : after.score;
  return {
    ...rest,
    picks: before.picks.join() === after.picks.join() ? target.picks : after.picks,
    comment: target.comment === before.comment ? after.comment : target.comment,
    ...(nextScore === undefined ? {} : { score: nextScore })
  };
}

/** T3 names a thread by id, or by a link whose last part is the id. */
function threadId(value: unknown): string {
  const raw = text(value, "thread", 500);
  const id = raw.startsWith("t3-thread://") ? raw.split("/").at(-1)! : raw;
  if (!/^[A-Za-z0-9][A-Za-z0-9:._%-]*$/.test(id) || /^https?:/i.test(id)) throw new ReviewInputError("thread must be the id of the T3 thread that asks, so the answers can go back to it.");
  return id;
}

function parseImage(value: unknown, where: string): ReviewImage | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new ReviewInputError(`${where}.image must be base64.`);
  const bytes = new Uint8Array(Buffer.from(value, "base64"));
  if (bytes.length > MAX_IMAGE_BYTES) throw new ReviewInputError(`${where}.image is larger than 2 MB.`);
  const contentType = imageType(bytes);
  if (!contentType) throw new ReviewInputError(`${where}.image must be a PNG, JPEG, WebP or GIF.`);
  return { contentType, bytes };
}

/** Reads the type from the bytes, so a page can never be stored and served as an image. */
function imageType(bytes: Uint8Array): string | undefined {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  return undefined;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ReviewInputError(`${name} must be an object.`);
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string, maximum: number): string {
  const result = optionalText(value, name, maximum);
  if (!result) throw new ReviewInputError(`${name} is required.`);
  return result;
}

function optionalText(value: unknown, name: string, maximum: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new ReviewInputError(`${name} must be text.`);
  const result = value.trim();
  if (result.length > maximum) throw new ReviewInputError(`${name} is longer than ${maximum} characters.`);
  return result;
}

function webAddress(value: unknown, name: string): string | undefined {
  const raw = optionalText(value, name, 2048);
  if (!raw) return undefined;
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) throw new ReviewInputError(`${name} must be a full http or https address.`);
  return url.toString();
}
