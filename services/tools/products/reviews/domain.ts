/** What an agent wants judged. Each type has its own answers, so one fixed verdict list never has to fit every question. */
export const REVIEW_ITEM_TYPES = ["approve", "choice", "rate", "text", "document", "task"] as const;
export type ReviewItemType = (typeof REVIEW_ITEM_TYPES)[number];

/** What kind of attention a round needs, in the order the inbox offers them. */
export const REVIEW_CATEGORIES = { go: "Go-ahead", decide: "Decisions", read: "To read", look: "To look at", do: "Only you" } as const;
export type ReviewCategory = keyof typeof REVIEW_CATEGORIES;
const CATEGORY_OF_TYPE: Record<ReviewItemType, ReviewCategory> = { approve: "go", choice: "decide", text: "decide", rate: "look", document: "read", task: "do" };

/**
 * `open` waits for answers, `sent` waits for delivery, `delivered` waits for the agent to report back.
 * Nothing in an open round reaches an agent, because its answers are still drafts.
 */
export const REVIEW_STATES = ["open", "sent", "delivered", "done", "cancelled"] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];

export type ReviewOption = Readonly<{ id: string; label: string; effect?: string }>;

/** A line has one version or several to choose from. Its id stays the same in every round. */
export type ReviewLine = Readonly<{ id: string; versions: readonly Readonly<{ id: string; text: string }>[]; aside: string }>;
export type ReviewSection = Readonly<{ id: string; title: string; lines: readonly ReviewLine[] }>;
export type ReviewDocument = Readonly<{ sections: readonly ReviewSection[] }>;

/** Quick reasons, so Max can react without having to find the words. */
export const NOTE_TAGS = {
  keep: { label: "Love it", on: "both" }, cut: { label: "Cut this", on: "both" }, word: { label: "Wrong word", on: "text" }, flow: { label: "Doesn't flow", on: "text" },
  ai: { label: "Sounds AI", on: "text" }, off: { label: "Looks off", on: "image" }, unclear: { label: "Unclear", on: "both" }, wrong: { label: "Not true", on: "text" }, question: { label: "Question", on: "both" }
} as const;
export type NoteTag = keyof typeof NOTE_TAGS;

type NoteText = Readonly<{ id: string; tag?: NoteTag; comment: string }>;
/** `rewrite` replaces exactly the quoted words. */
export type LineNote = NoteText & Readonly<{ line: string; version: string; start: number; end: number; quote: string; rewrite?: string }>;
/** A spot on the item's picture, as a share of its width and height. */
export type PinNote = NoteText & Readonly<{ x: number; y: number }>;
export type ReviewNote = LineNote | PinNote;

/** `picks` holds option ids. A comment or a note without a pick is feedback, never an approval. */
export type ReviewAnswer = Readonly<{ picks: readonly string[]; score?: number; comment: string; notes?: readonly ReviewNote[]; versions?: Readonly<Record<string, string>> }>;

export type ReviewItem = Readonly<{
  id: string;
  type: ReviewItemType;
  title: string;
  body: string;
  link?: string;
  hasImage: boolean;
  document?: ReviewDocument;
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
  category: ReviewCategory;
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
export type ReviewHistory = Readonly<Record<string, Readonly<{ round: number; type: ReviewItemType; options: readonly ReviewOption[]; document?: ReviewDocument; answer: ReviewAnswer; outcome: string }>>>;

export type ReviewImage = Readonly<{ contentType: string; bytes: Uint8Array }>;
export type ReviewItemInput = Omit<ReviewItem, "hasImage" | "answer" | "outcome"> & Readonly<{ image?: ReviewImage }>;
export type ReviewRoundInput = Readonly<{
  key: string; project: string; thread: string; title: string; category: ReviewCategory; context: string; next: string; ifUnanswered: string;
  link?: string; blocking: boolean; items: readonly ReviewItemInput[];
}>;

export class ReviewInputError extends Error {}
/** The round changed state, so the request no longer applies to it. */
export class ReviewConflict extends Error {}

export const MAX_ITEMS = 30;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_LINES = 500;
const MAX_NOTES = 200;
export const STUCK_AFTER_MS = 24 * 60 * 60 * 1000;
/** Offered on every item: the question goes back to the agent and counts as unanswered. */
export const NEEDS_CONTEXT = "context";
export const NONE_OF_THESE = "none";

const RATE_OPTIONS: readonly ReviewOption[] = [{ id: "keep", label: "Keep" }, { id: "change", label: "Change" }, { id: "drop", label: "Drop" }];
const DOCUMENT_OPTIONS: readonly ReviewOption[] = [{ id: "good", label: "Good to go", effect: "Your notes go in, and it moves on." }, { id: "change", label: "Change", effect: "You see it again after the changes." }, { id: "restart", label: "Start over", effect: "It needs another approach." }];
const TASK_OPTIONS: readonly ReviewOption[] = [{ id: "done", label: "Done" }, { id: "later", label: "Not now" }, { id: "cannot", label: "I can't" }];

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
  const kinds = new Set(items.map((item) => CATEGORY_OF_TYPE[item.type]));
  const category = input.category ?? (kinds.size === 1 ? [...kinds][0] : "decide");
  if (typeof category !== "string" || !Object.hasOwn(REVIEW_CATEGORIES, category)) throw new ReviewInputError(`category must be one of ${Object.keys(REVIEW_CATEGORIES).join(", ")}.`);
  return {
    key, project, thread: threadId(input.thread), title: text(input.title, "title", 200), category: category as ReviewCategory, context: optionalText(input.context, "context", 4000),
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
  const document = type === "document" ? parseDocument(input.document, `${where}.document`) : undefined;
  return {
    id, type, title: text(input.title, `${where}.title`, 300), body: optionalText(input.body, `${where}.body`, 4000), options,
    multiple: type === "choice" && input.multiple === true, changed: optionalText(input.changed, `${where}.changed`, 1000),
    ...(recommended ? { recommended } : {}), ...(link ? { link } : {}), ...(image ? { image } : {}), ...(document ? { document } : {})
  };
}

function parseDocument(value: unknown, where: string): ReviewDocument {
  const input = record(value, where);
  if (!Array.isArray(input.sections) || !input.sections.length) throw new ReviewInputError(`${where}.sections needs at least one section.`);
  const sections = input.sections.map((entry, index): ReviewSection => {
    const at = `${where}.sections[${index}]`;
    const section = record(entry, at);
    if (!Array.isArray(section.lines) || !section.lines.length) throw new ReviewInputError(`${at}.lines needs at least one line.`);
    return { id: partId(section.id, `${at}.id`), title: optionalText(section.title, `${at}.title`, 200), lines: section.lines.map((line, position) => parseLine(line, `${at}.lines[${position}]`)) };
  });
  const lines = sections.flatMap((section) => section.lines);
  if (lines.length > MAX_LINES) throw new ReviewInputError(`${where} holds up to ${MAX_LINES} lines. Split it into several items.`);
  if (new Set(lines.map((line) => line.id)).size !== lines.length) throw new ReviewInputError(`${where}: each line needs its own id.`);
  return { sections };
}

function parseLine(value: unknown, where: string): ReviewLine {
  const input = record(value, where);
  if (input.versions !== undefined && (!Array.isArray(input.versions) || input.versions.length < 2 || input.versions.length > 8)) throw new ReviewInputError(`${where}.versions needs 2 to 8 versions. Use text for a line with one.`);
  const versions = Array.isArray(input.versions)
    ? input.versions.map((entry, index) => { const version = record(entry, `${where}.versions[${index}]`); return { id: partId(version.id, `${where}.versions[${index}].id`), text: text(version.text, `${where}.versions[${index}].text`, 4000) }; })
    : [{ id: "a", text: text(input.text, `${where}.text`, 4000) }];
  if (new Set(versions.map((version) => version.id)).size !== versions.length) throw new ReviewInputError(`${where}: each version needs its own id.`);
  return { id: partId(input.id, `${where}.id`), versions, aside: optionalText(input.aside, `${where}.aside`, 500) };
}

function partId(value: unknown, name: string): string {
  const id = text(value, name, 64);
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new ReviewInputError(`${name} may use lowercase letters, digits, hyphens and underscores.`);
  return id;
}

function parseOptions(type: ReviewItemType, input: Record<string, unknown>, where: string): readonly ReviewOption[] {
  if (type === "text") return [];
  if (type === "rate") return RATE_OPTIONS;
  if (type === "document") return DOCUMENT_OPTIONS;
  if (type === "task") return TASK_OPTIONS;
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
export function parseReviewAnswer(item: Pick<ReviewItem, "type" | "options" | "multiple" | "document"> & { hasImage?: boolean }, value: unknown): ReviewAnswer | undefined {
  const input = record(value, "The answer");
  const comment = optionalText(input.comment, "The comment", 4000);
  if (!Array.isArray(input.picks) || !input.picks.every((pick) => typeof pick === "string")) throw new ReviewInputError("The answer is not valid.");
  const picks = [...new Set(input.picks as string[])];
  const allowed = new Set([...item.options.map((option) => option.id), NEEDS_CONTEXT, ...(item.type === "choice" ? [NONE_OF_THESE] : [])]);
  if (picks.some((pick) => !allowed.has(pick))) throw new ReviewInputError("This answer is not one of the options.");
  if (picks.length > 1 && (!item.multiple || picks.includes(NEEDS_CONTEXT) || picks.includes(NONE_OF_THESE))) throw new ReviewInputError("Choose one answer.");
  if (input.score !== undefined && (item.type !== "rate" || !Number.isInteger(input.score) || (input.score as number) < 1 || (input.score as number) > 10)) throw new ReviewInputError("A score is a whole number from 1 to 10.");
  const notes = parseNotes(item, input.notes);
  const versions = parseVersions(item, input.versions);
  const answer = { picks, comment, ...(input.score === undefined ? {} : { score: input.score as number }), ...(notes.length ? { notes } : {}), ...(Object.keys(versions).length ? { versions } : {}) };
  return hasAnswer(answer) ? answer : undefined;
}

export function hasAnswer(answer: ReviewAnswer | undefined): boolean {
  return Boolean(answer && (answer.picks.length || answer.score !== undefined || answer.comment.trim() || answer.notes?.length || (answer.versions && Object.keys(answer.versions).length)));
}

export const hasContent = (note: ReviewNote) => Boolean(note.tag || note.comment.trim() || (!isPin(note) && note.rewrite !== undefined && note.rewrite !== note.quote));
export const isPin = (note: ReviewNote): note is PinNote => "x" in note;

function parseNotes(item: Pick<ReviewItem, "document"> & { hasImage?: boolean }, value: unknown): ReviewNote[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_NOTES) throw new ReviewInputError(`An item takes up to ${MAX_NOTES} notes.`);
  const notes = value.map((entry): ReviewNote => {
    const input = record(entry, "The note");
    const pin = input.x !== undefined;
    const tag = input.tag as NoteTag | undefined;
    if (tag !== undefined && (typeof tag !== "string" || !Object.hasOwn(NOTE_TAGS, tag) || NOTE_TAGS[tag].on === (pin ? "text" : "image"))) throw new ReviewInputError("This note has an unknown label.");
    const base = { id: text(input.id, "The note id", 64), comment: optionalText(input.comment, "The note", 4000), ...(tag ? { tag } : {}) };
    if (pin) {
      if (!item.hasImage || ![input.x, input.y].every((share) => typeof share === "number" && share >= 0 && share <= 1)) throw new ReviewInputError("This note does not point into the picture.");
      return { ...base, x: input.x as number, y: input.y as number };
    }
    const line = documentLines(item.document).find((line) => line.id === input.line);
    const version = line?.versions.find((version) => version.id === input.version);
    const { start, end } = input as { start: number; end: number };
    if (!line || !version || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > version.text.length) throw new ReviewInputError("This note does not point to a line of the text.");
    // The quote is read from the stored text, so the agent always sees the words the note is about.
    const quote = version.text.slice(start, end);
    const rewrite = input.rewrite === undefined ? undefined : optionalText(input.rewrite, "The rewrite", 4000);
    return { ...base, line: line.id, version: version.id, start, end, quote, ...(rewrite && rewrite !== quote ? { rewrite } : {}) };
  }).filter(hasContent);
  if (new Set(notes.map((note) => note.id)).size !== notes.length) throw new ReviewInputError("Each note needs its own id.");
  return notes;
}

function parseVersions(item: Pick<ReviewItem, "document">, value: unknown): Record<string, string> {
  if (value === undefined) return {};
  const lines = new Map(documentLines(item.document).map((line) => [line.id, line]));
  return Object.fromEntries(Object.entries(record(value, "The versions")).map(([line, version]) => {
    if (typeof version !== "string" || !lines.get(line)?.versions.some((entry) => entry.id === version)) throw new ReviewInputError("This version is not part of the text.");
    return [line, version];
  }));
}

export const documentLines = (document: ReviewDocument | undefined): readonly ReviewLine[] => document?.sections.flatMap((section) => section.lines) ?? [];

/** The line as Max would have it: the picked version, or the first one, with the cuts and rewrites in place. */
export function readLine(line: ReviewLine, answer: ReviewAnswer | undefined): string {
  const version = line.versions.find((entry) => entry.id === answer?.versions?.[line.id]) ?? line.versions[0]!;
  let result = version.text, before = result.length;
  const rewrites = (answer?.notes ?? []).filter((note): note is LineNote => !isPin(note) && note.line === line.id && note.version === version.id && (note.rewrite !== undefined || note.tag === "cut"));
  for (const note of rewrites.sort((one, other) => other.start - one.start)) {
    if (note.end > before) continue;
    result = result.slice(0, note.start) + (note.rewrite ?? "") + result.slice(note.end);
    before = note.start;
  }
  return rewrites.length ? result.replace(/ {2,}/g, " ").replace(/ +([,.!?;:])/g, "$1").trim() : result;
}

/** Why a round cannot be sent yet, by item id. "Change" without a comment tells the agent nothing. */
export function sendProblems(items: readonly Pick<ReviewItem, "id" | "answer">[]): Readonly<Record<string, string>> {
  return Object.fromEntries(items.flatMap(({ id, answer }) => {
    if (answer?.picks.includes("change") && !answer.comment && !answer.notes?.length) return [[id, "Say what to change, or put a note on it."]];
    if (answer?.notes?.some((note) => note.tag === "question" && !note.comment.trim())) return [[id, "One note is marked Question. Write what you want to know."]];
    return [];
  }));
}

export function isStuck(round: Pick<ReviewRoundSummary, "state" | "sentAt">, now: number) {
  return (round.state === "sent" || round.state === "delivered") && round.sentAt !== undefined && now - Date.parse(round.sentAt) > STUCK_AFTER_MS;
}

export function answerLabel(item: Pick<ReviewItem, "options">, answer: ReviewAnswer): string {
  const names = answer.picks.map((pick) => pick === NEEDS_CONTEXT ? "Needs more context" : pick === NONE_OF_THESE ? "None of these" : item.options.find((option) => option.id === pick)?.label ?? pick);
  const notes = answer.notes?.length ?? 0;
  return [names.join(", "), answer.score === undefined ? "" : `${answer.score}/10`, notes ? `${notes} ${notes === 1 ? "note" : "notes"}` : ""].filter(Boolean).join(" · ");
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
