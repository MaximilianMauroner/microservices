/** What an agent wants judged. Each type has its own answers, so one fixed verdict list never has to fit every question. */
export const REVIEW_ITEM_TYPES = ["approve", "choice", "rate", "text", "document", "compare", "order", "task"] as const;
export type ReviewItemType = (typeof REVIEW_ITEM_TYPES)[number];

/** What kind of attention a round needs, in the order the inbox offers them. */
export const REVIEW_CATEGORIES = { go: "Go-ahead", decide: "Decisions", read: "To read", look: "To look at", do: "Only you" } as const;
export type ReviewCategory = keyof typeof REVIEW_CATEGORIES;
const CATEGORY_OF_TYPE: Record<ReviewItemType, ReviewCategory> = { approve: "go", choice: "decide", text: "decide", rate: "look", document: "read", compare: "look", order: "decide", task: "do" };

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
/** From `start` in this line to `end`, which is in the line `to` when the comment covers more than one. */
export type LineAnchor = Readonly<{ line: string; version: string; start: number; end: number; to?: Readonly<{ line: string; version: string }> }>;
/** `rewrite` replaces exactly the quoted words, and only within one line. */
export type LineNote = NoteText & LineAnchor & Readonly<{ quote: string; rewrite?: string }>;
/** A spot on one of the item's pictures, as a share of its width and height. */
export type PinNote = NoteText & Readonly<{ picture: string; x: number; y: number }>;
export type ReviewNote = LineNote | PinNote;

/** `own` pictures are the ones Max added to the answer. */
export type ReviewPicture = Readonly<{ id: string; label: string; own: boolean; /** It is a video. */ video?: boolean }>;
export type ReviewBrief = Readonly<{ changes: readonly string[]; risk: string; undo: string }>;

/** What the agent said to a comment, by comment id. */
export type ReviewReplies = Readonly<Record<string, string>>;

/**
 * `versions` maps a line of a text, or a part of a comparison, to the picked version. `order` and `later` hold option ids,
 * and `pictures` the ids of the pictures Max added. `picks` holds option ids. A comment or a note without a pick is feedback, never an approval.
 */
export type ReviewAnswer = Readonly<{ picks: readonly string[]; score?: number; comment: string; notes?: readonly ReviewNote[]; versions?: Readonly<Record<string, string>>; order?: readonly string[]; later?: readonly string[]; pictures?: readonly string[] }>;

export type ReviewItem = Readonly<{
  id: string;
  type: ReviewItemType;
  title: string;
  body: string;
  link?: string;
  pictures: readonly ReviewPicture[];
  document?: ReviewDocument;
  /** What Max can mix from the versions of a comparison, such as words and layout. */
  parts?: readonly ReviewOption[];
  /** What Max needs to know before a merge, a release or another step that is hard to undo. */
  brief?: ReviewBrief;
  options: readonly ReviewOption[];
  multiple: boolean;
  recommended?: string;
  /** What the agent changed since the previous round. */
  changed: string;
  answer?: ReviewAnswer;
  /** What the agent did with the answer. */
  outcome: string;
  replies: ReviewReplies;
}>;

export type ReviewDismissal = "pending" | "delivered";
export type ReviewRoundSummary = Readonly<{
  id: string;
  key: string;
  round: number;
  /** The repository the round is about, or `null` for no project. */
  project: string | null;
  title: string;
  category: ReviewCategory;
  blocking: boolean;
  state: ReviewState;
  /** Set when Max dismissed the round: whether its thread has been told. */
  dismissal?: ReviewDismissal;
  /** Put off by Max. Only means something while the round is open. */
  later: boolean;
  /** When it comes back by itself. Missing when Max put it off without a time. */
  snoozedUntil?: string;
  /** The agent's report is new to Max. */
  unread: boolean;
  itemCount: number;
  answeredCount: number;
  createdAt: string;
  sentAt?: string;
  closedAt?: string;
}>;

/** `ask` says what to do, `answered` has one entry per item, and `result` is what the agent did. */
export type InboxRound = ReviewRoundSummary & Readonly<{ ask: string; answered: readonly boolean[]; result: string }>;

export type ReviewRound = ReviewRoundSummary & Readonly<{
  thread: string;
  context: string;
  /** What the agent does once the answers arrive. */
  next: string;
  ifUnanswered: string;
  link?: string;
  /** Where to say that Max answered. Secret, so only a round read for an agent has it. */
  callback?: string;
  note: string;
  /** The revision of each draft, and the last action under `ROUND`, for the page that edits them. Agents never see it. */
  revisions?: Readonly<Record<string, string>>;
  items: readonly ReviewItem[];
}>;

/** The previous round's answers by item id, so a new round shows what was said last time. */
export type ReviewHistory = Readonly<Record<string, Readonly<{ round: number; type: ReviewItemType; options: readonly ReviewOption[]; document?: ReviewDocument; parts?: readonly ReviewOption[]; answer: ReviewAnswer; outcome: string; replies: ReviewReplies }>>>;

export type ReviewImage = Readonly<{ contentType: string; bytes: Uint8Array }>;
export type ReviewItemInput = Omit<ReviewItem, "pictures" | "answer" | "outcome" | "replies"> & Readonly<{ pictures: readonly Readonly<{ id: string; label: string; image: ReviewImage }>[] }>;
export type ReviewRoundInput = Readonly<{
  key: string; project: string | null; thread: string; title: string; category: ReviewCategory; context: string; next: string; ifUnanswered: string;
  link?: string; callback?: string; blocking: boolean; items: readonly ReviewItemInput[];
}>;

/** What T3 Code calls work outside a repository. */
export const NO_PROJECT = "No project";

export class ReviewInputError extends Error {}
/** The round changed state, so the request no longer applies to it. */
export class ReviewConflict extends Error {}
/** Newer drafts are saved than the ones the request started from. `saved` holds those. */
export class ReviewAnswersChanged extends ReviewConflict {
  constructor(message: string, readonly saved: SavedDrafts) { super(message); }
}

/** The note about the whole round is a draft like the answers. An item id never starts with a colon. */
export const NOTE = ":note";
/** An answer, `null` for none that is saved, or the text of the note. */
export type Draft = ReviewAnswer | string | null;
/** `revision` differs after every write, also when a later one saves the same content again. */
/** `unseen` means that it says the same as the page, but another page had written it. What the page wrote since is then older than that. */
export type SavedDraft = Readonly<{ draft: Draft; revision: string; unseen?: true }>;
export type SavedDrafts = Readonly<Record<string, SavedDraft>>;
/** One save by a page. It replaces the revision `base`, or one of `mine`: the ids of the page's own earlier saves that got no reply. */
export type DraftWrite = Readonly<{ id: string; base: string; mine: readonly string[] }>;

/** Where a round keeps the id of what Max did last with the whole of it, beside the ids of its drafts. */
export const ROUND = ":round";
/** One Send, Snooze, Dismiss, Bring back, Undo or Mark finished. It follows the action `base`, and does nothing when there was another one since. */
export type RoundAction = Readonly<{ id: string; base: string }>;
/** `agoMs` is the time since then, by the clock of the database. `refused` and `conflict` mean that nothing happened. The next try follows `last` when there is one. `unclear` means that nobody can say any more. */
export type ActionReply = Readonly<{ done: Readonly<{ agoMs: number }> }> | Readonly<{ conflict: SavedDrafts }> | Readonly<{ refused: string; last?: string | undefined }> | Readonly<{ unclear: string }>;

export const MAX_ITEMS = 30;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
/** Two of these, for before and after, still fit into one request. */
export const MAX_VIDEO_BYTES = 8 * 1024 * 1024;
/** A phone screenshot is often larger than a picture an agent prepared. */
export const MAX_OWN_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_OWN_IMAGES = 10;
export const isVideo = (contentType: string) => contentType.startsWith("video/");
/** The page knows a file that Max has just added only by its id. */
const OWN_VIDEO = "video-";
export const ownPictureId = (id: string, contentType: string) => isVideo(contentType) ? OWN_VIDEO + id : id;
export const isOwnVideo = (id: string) => id.startsWith(OWN_VIDEO);
const MAX_LINES = 500;
const MAX_NOTES = 200;
/** How long Max can take back a Send or a dismissal. */
export const UNDO_MS = 10_000;
/** Sent answers reach the agent after this time. It is longer than the undo, so an agent never acts on answers that were taken back. */
export const HOLD_MS = 15_000;
export const STUCK_AFTER_MS = 24 * 60 * 60 * 1000;
/** Offered on every item: the question goes back to the agent and counts as unanswered. */
export const NEEDS_CONTEXT = "context";
export const NONE_OF_THESE = "none";

const PAIR = [{ id: "before", label: "Before" }, { id: "after", label: "After" }] as const;
/** One of several pictures of the same thing: before, after, or a version of a comparison. */
export const isVersion = (id: string) => id.startsWith("option-") || PAIR.some((picture) => picture.id === id);
/** The pictures of an item from before and after a change. */
export const pairOf = (item: Pick<ReviewItem, "pictures">) => item.pictures.filter((picture) => PAIR.some(({ id }) => id === picture.id));

const RATE_OPTIONS: readonly ReviewOption[] = [{ id: "keep", label: "Keep" }, { id: "change", label: "Change" }, { id: "drop", label: "Drop" }];
const DOCUMENT_OPTIONS: readonly ReviewOption[] = [{ id: "good", label: "Good to go", effect: "Your comments go in, and it moves on." }, { id: "change", label: "Change", effect: "You see it again after the changes." }, { id: "restart", label: "Start over", effect: "It needs another approach." }];
const TASK_OPTIONS: readonly ReviewOption[] = [{ id: "done", label: "Done" }, { id: "later", label: "Not now" }, { id: "cannot", label: "I can't" }];

export function parseReviewRound(value: unknown): ReviewRoundInput {
  const input = record(value, "The round");
  const key = text(input.key, "key", 200);
  if (!/^[A-Za-z0-9][A-Za-z0-9:._/#-]*$/.test(key)) throw new ReviewInputError("key may use letters, digits and : . _ / # - only, such as my-app:release-4:screens.");
  // Leaving it out is a mistake, so an agent has to say that there is no project.
  const project = input.project === null ? null : text(input.project, "project (the repository name, or null for no project)", 80);
  if (project !== null && !/^[a-z0-9][a-z0-9._-]*$/.test(project)) throw new ReviewInputError("project must be the repository name in lowercase, such as my-app, or null for no project.");
  if (!Array.isArray(input.items) || !input.items.length) throw new ReviewInputError("items needs at least one item.");
  if (input.items.length > MAX_ITEMS) throw new ReviewInputError(`A round holds up to ${MAX_ITEMS} items.`);
  const items = input.items.map(parseItem);
  if (new Set(items.map((item) => item.id)).size !== items.length) throw new ReviewInputError("Each item needs its own id.");
  const link = webAddress(input.link, "link");
  const callback = webAddress(input.callback, "callback");
  if (callback && !callback.startsWith("https://")) throw new ReviewInputError("callback must be an https address.");
  const kinds = new Set(items.map((item) => CATEGORY_OF_TYPE[item.type]));
  const category = input.category ?? (kinds.size === 1 ? [...kinds][0] : "decide");
  if (typeof category !== "string" || !Object.hasOwn(REVIEW_CATEGORIES, category)) throw new ReviewInputError(`category must be one of ${Object.keys(REVIEW_CATEGORIES).join(", ")}.`);
  return {
    key, project, thread: threadId(input.thread), title: text(input.title, "title", 200), category: category as ReviewCategory, context: optionalText(input.context, "context", 4000),
    next: text(input.next, "next (what you will do with the answers)", 1000),
    ifUnanswered: text(input.ifUnanswered, "ifUnanswered (what happens without an answer)", 1000),
    ...(link ? { link } : {}), ...(callback ? { callback } : {}), blocking: input.blocking === true, items
  };
}

function parseItem(value: unknown, index: number): ReviewItemInput {
  const where = `items[${index}]`;
  const input = record(value, where);
  const id = text(input.id, `${where}.id`, 64);
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new ReviewInputError(`${where}.id may use lowercase letters, digits, hyphens and underscores. Keep it the same in every round.`);
  // Answers are looked up by id, and every object already has a property with this name.
  if (id in {}) throw new ReviewInputError(`${where}.id cannot be ${id}.`);
  if (!REVIEW_ITEM_TYPES.includes(input.type as ReviewItemType)) throw new ReviewInputError(`${where}.type must be one of ${REVIEW_ITEM_TYPES.join(", ")}.`);
  const type = input.type as ReviewItemType;
  const options = parseOptions(type, input, where);
  const recommended = optionalText(input.recommended, `${where}.recommended`, 64);
  if (recommended && !options.some((option) => option.id === recommended)) throw new ReviewInputError(`${where}.recommended must be the id of one of its options.`);
  const link = webAddress(input.link, `${where}.link`);
  const brief = type === "approve" && input.brief !== undefined ? parseBrief(input.brief, `${where}.brief`) : undefined;
  const parts = type === "compare" && input.parts !== undefined ? parseList(input.parts, `${where}.parts`, 1, 8, []) : undefined;
  const pictures = [
    { id: "main", label: "", image: parseImage(input.image, where) },
    ...parsePair(type, input, brief ? input.brief as Record<string, unknown> : {}, where),
    ...(type === "compare" ? options.map((option, position) => ({ id: `option-${option.id}`, label: option.label, image: parseImage((input.options as Record<string, unknown>[])[position]!.image, `${where}.options[${position}]`) })) : [])
  ].flatMap(({ image, ...picture }) => image ? [{ ...picture, image }] : []);
  const document = type === "document" ? parseDocument(input.document, `${where}.document`) : undefined;
  return {
    id, type, title: text(input.title, `${where}.title`, 300), body: optionalText(input.body, `${where}.body`, 4000), options,
    multiple: type === "choice" && input.multiple === true, changed: optionalText(input.changed, `${where}.changed`, 1000),
    ...(recommended ? { recommended } : {}), ...(link ? { link } : {}), ...(document ? { document } : {}), ...(parts ? { parts } : {}), ...(brief ? { brief } : {}), pictures
  };
}

/** What a change looked like before and after it. Any question can show both, and a brief can also hold them. */
function parsePair(type: ReviewItemType, input: Record<string, unknown>, brief: Record<string, unknown>, where: string) {
  const given = (from: Record<string, unknown>) => PAIR.filter(({ id }) => from[id]).length, count = given(input);
  if (count && type === "compare") throw new ReviewInputError(`${where}: a compare item shows its options, so it cannot have before and after. Use another type, such as rate or approve.`);
  if (count === 1) throw new ReviewInputError(`${where} needs both before and after, or neither.`);
  if (count && given(brief)) throw new ReviewInputError(`${where} has before and after twice. Leave them out of its brief.`);
  const [from, at] = count ? [input, where] : [brief, `${where}.brief`];
  return PAIR.map(({ id, label }) => ({ id, label, image: parseImage(from[id], `${at}.${id}`) }));
}

function parseBrief(value: unknown, where: string): ReviewBrief {
  const input = record(value, where);
  if (!Array.isArray(input.changes) || !input.changes.length || input.changes.length > 12) throw new ReviewInputError(`${where}.changes needs 1 to 12 entries.`);
  return { changes: input.changes.map((change, index) => text(change, `${where}.changes[${index}]`, 300)), risk: text(input.risk, `${where}.risk (what can go wrong)`, 1000), undo: text(input.undo, `${where}.undo (how to undo it)`, 1000) };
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
  return parseList(input.options, `${where}.options`, 2, type === "compare" ? 6 : type === "order" ? 30 : 12, [NONE_OF_THESE, NEEDS_CONTEXT]);
}

function parseList(value: unknown, where: string, least: number, most: number, reserved: readonly string[]): readonly ReviewOption[] {
  if (!Array.isArray(value) || value.length < least || value.length > most) throw new ReviewInputError(`${where} needs ${least} to ${most} entries.`);
  const options = value.map((entry, index) => {
    const option = record(entry, `${where}[${index}]`);
    const id = partId(option.id, `${where}[${index}].id`);
    if (reserved.includes(id)) throw new ReviewInputError(`${where}: every choice already offers "${id}", so an option cannot use that id.`);
    const effect = optionalText(option.effect, `${where}[${index}].effect`, 1000);
    return { id, label: text(option.label, `${where}[${index}].label`, 200), ...(effect ? { effect } : {}) };
  });
  if (new Set(options.map((option) => option.id)).size !== options.length) throw new ReviewInputError(`${where}: each entry needs its own id.`);
  return options;
}

/** Checks a draft answer against its item. Returns undefined when the draft is empty, which clears the answer. */
export function parseReviewAnswer(item: Pick<ReviewItem, "type" | "options" | "multiple" | "document" | "parts"> & { pictures?: readonly (Pick<ReviewPicture, "id"> & { own?: boolean })[] }, value: unknown): ReviewAnswer | undefined {
  const input = record(value, "The answer");
  const comment = optionalText(input.comment, "The comment", 4000);
  if (!Array.isArray(input.picks) || !input.picks.every((pick) => typeof pick === "string")) throw new ReviewInputError("The answer is not valid.");
  const picks = [...new Set(input.picks as string[])];
  const allowed = new Set([...(item.type === "order" ? [] : item.options.map((option) => option.id)), NEEDS_CONTEXT, ...(item.type === "choice" || item.type === "compare" ? [NONE_OF_THESE] : [])]);
  if (picks.some((pick) => !allowed.has(pick))) throw new ReviewInputError("This answer is not one of the options.");
  if (picks.length > 1 && (!item.multiple || picks.includes(NEEDS_CONTEXT) || picks.includes(NONE_OF_THESE))) throw new ReviewInputError("Choose one answer.");
  if (input.score !== undefined && (item.type !== "rate" || !Number.isInteger(input.score) || (input.score as number) < 1 || (input.score as number) > 10)) throw new ReviewInputError("A score is a whole number from 1 to 10.");
  const pictures = parseOwnPictures(item.pictures, input.pictures);
  const notes = parseNotes({ ...item, pictures: (item.pictures ?? []).filter((picture) => !picture.own || pictures.includes(picture.id)) }, input.notes);
  const versions = parseVersions(item, input.versions);
  const answer = { picks, comment, ...(input.score === undefined ? {} : { score: input.score as number }), ...(notes.length ? { notes } : {}), ...(Object.keys(versions).length ? { versions } : {}), ...parseOrder(item, input), ...(pictures.length ? { pictures } : {}) };
  return hasAnswer(answer) ? answer : undefined;
}

/** Tells whether two drafts are the same once they are saved. The page and the server both ask this. Without an `item` it is the note. */
export function sameDraft(item: ReviewItem | undefined, one: Draft, other: Draft): boolean {
  return JSON.stringify(savedForm(item, one)) === JSON.stringify(savedForm(item, other));
}

function savedForm(item: ReviewItem | undefined, draft: Draft): Draft {
  if (!item || typeof draft === "string") return String(draft ?? "").trim();
  if (!draft) return null;
  // The page can know the round from before a picture was added.
  try { return parseReviewAnswer({ ...item, pictures: [...item.pictures, ...(draft.pictures ?? []).map((id) => ({ id, own: true }))] }, draft) ?? null; } catch { return draft; }
}

export const parseNote = (value: unknown): string => optionalText(value, "The note", 4000);

export function hasAnswer(answer: ReviewAnswer | undefined): boolean {
  return Boolean(answer && (answer.picks.length || answer.score !== undefined || answer.comment.trim() || answer.notes?.length || answer.order || answer.pictures?.length || (answer.versions && Object.keys(answer.versions).length)));
}

function parseOwnPictures(all: readonly (Pick<ReviewPicture, "id"> & { own?: boolean })[] = [], value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_OWN_IMAGES || value.some((id) => !all.some((picture) => picture.own && picture.id === id))) throw new ReviewInputError("A picture in this answer was not uploaded.");
  return [...new Set(value as string[])];
}

/** An order names every option once, either in `order` or in `later`. */
function parseOrder(item: Pick<ReviewItem, "type" | "options">, input: Record<string, unknown>): Pick<ReviewAnswer, "order" | "later"> {
  if (input.order === undefined && input.later === undefined) return {};
  const { order, later = [] } = input;
  if (item.type !== "order" || !Array.isArray(order) || !Array.isArray(later)) throw new ReviewInputError("This order is not valid.");
  const all = [...order, ...later];
  if (all.length !== item.options.length || item.options.some((option) => !all.includes(option.id))) throw new ReviewInputError("The order must name every option once.");
  return { order, ...(later.length ? { later } : {}) };
}

export const hasContent = (note: ReviewNote) => Boolean(note.tag || note.comment.trim() || (!isPin(note) && note.rewrite !== undefined && note.rewrite !== note.quote));
export const isPin = (note: ReviewNote): note is PinNote => "x" in note;

function parseNotes(item: Pick<ReviewItem, "document"> & { pictures?: readonly Pick<ReviewPicture, "id">[] }, value: unknown): ReviewNote[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_NOTES) throw new ReviewInputError(`An item takes up to ${MAX_NOTES} comments.`);
  const notes = value.map((entry): ReviewNote => {
    const input = record(entry, "The comment");
    const pin = input.x !== undefined;
    const tag = input.tag as NoteTag | undefined;
    if (tag !== undefined && (typeof tag !== "string" || !Object.hasOwn(NOTE_TAGS, tag) || NOTE_TAGS[tag].on === (pin ? "text" : "image"))) throw new ReviewInputError("This comment has an unknown label.");
    const base = { id: text(input.id, "The comment id", 64), comment: optionalText(input.comment, "The comment", 4000), ...(tag ? { tag } : {}) };
    if (pin) {
      if (!item.pictures?.some((picture) => picture.id === input.picture) || ![input.x, input.y].every((share) => typeof share === "number" && share >= 0 && share <= 1)) throw new ReviewInputError("This comment does not point into the picture.");
      return { ...base, picture: input.picture as string, x: input.x as number, y: input.y as number };
    }
    const to = input.to === undefined ? undefined : record(input.to, "The end of the comment");
    const anchor = { line: String(input.line), version: String(input.version), start: input.start as number, end: input.end as number, ...(to && (to.line !== input.line || to.version !== input.version) ? { to: { line: String(to.line), version: String(to.version) } } : {}) };
    const spans = noteSpans(item.document, anchor);
    if (!spans.length || spans.some(({ start, end, text }) => !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > text.length)) throw new ReviewInputError("This comment does not point into the text.");
    // The quote is read from the stored text, so the agent always sees the words the comment is about.
    const quote = spans.map(({ start, end, text }) => text.slice(start, end)).join("\n");
    const rewrite = input.rewrite === undefined || spans.length > 1 ? undefined : exactText(input.rewrite, "The suggested edit", 4000);
    return { ...base, ...anchor, quote, ...(rewrite !== undefined && rewrite !== quote ? { rewrite } : {}) };
  }).filter(hasContent);
  if (new Set(notes.map((note) => note.id)).size !== notes.length) throw new ReviewInputError("Each comment needs its own id.");
  return notes;
}

function parseVersions(item: Pick<ReviewItem, "document" | "parts" | "options">, value: unknown): Record<string, string> {
  if (value === undefined) return {};
  const offered = new Map<string, readonly Readonly<{ id: string }>[]>([...documentLines(item.document).map((line) => [line.id, line.versions] as const), ...(item.parts ?? []).map((part) => [part.id, item.options] as const)]);
  return Object.fromEntries(Object.entries(record(value, "The versions")).map(([line, version]) => {
    if (typeof version !== "string" || !offered.get(line)?.some((entry) => entry.id === version)) throw new ReviewInputError("This version is not one of the choices.");
    return [line, version] as const;
    // PostgreSQL keeps the keys in an order of its own.
  }).sort(([one], [other]) => one < other ? -1 : 1));
}

export const documentLines = (document: ReviewDocument | undefined): readonly ReviewLine[] => document?.sections.flatMap((section) => section.lines) ?? [];

/** Every version of every line, in reading order. A comment can run from one into a later one. */
const paragraphs = (document: ReviewDocument | undefined) => documentLines(document).flatMap((line) => line.versions.map((version) => ({ line: line.id, version: version.id, text: version.text })));

/** The part of each paragraph that a comment covers. */
export function noteSpans(document: ReviewDocument | undefined, note: LineAnchor): readonly Readonly<{ line: string; version: string; start: number; end: number; text: string }>[] {
  const all = paragraphs(document), at = (line: string, version: string) => all.findIndex((entry) => entry.line === line && entry.version === version);
  const first = at(note.line, note.version), last = note.to ? at(note.to.line, note.to.version) : first;
  if (first < 0 || last < first) return [];
  return all.slice(first, last + 1).map((entry, index) => ({ ...entry, start: index ? 0 : note.start, end: index === last - first ? note.end : entry.text.length }));
}

/** The line as Max would have it: the picked version, or the first one, with the cuts and suggested edits in place. */
export function readLine(document: ReviewDocument, line: ReviewLine, answer: ReviewAnswer | undefined): string {
  const version = line.versions.find((entry) => entry.id === answer?.versions?.[line.id]) ?? line.versions[0]!;
  let result = version.text, before = result.length;
  const edits = (answer?.notes ?? []).flatMap((note) => isPin(note) || (note.rewrite === undefined && note.tag !== "cut") ? [] : noteSpans(document, note).filter((span) => span.line === line.id && span.version === version.id).map((span) => ({ ...span, rewrite: note.rewrite ?? "" })));
  for (const edit of edits.sort((one, other) => other.start - one.start)) {
    if (edit.end > before) continue;
    result = result.slice(0, edit.start) + edit.rewrite + result.slice(edit.end);
    before = edit.start;
  }
  return edits.length ? result.replace(/ {2,}/g, " ").replace(/ +([,.!?;:])/g, "$1").trim() : result;
}

/** Why a round cannot be sent yet, by item id. "Change" without a comment tells the agent nothing. */
export function sendProblems(items: readonly Pick<ReviewItem, "id" | "answer">[]): Readonly<Record<string, string>> {
  return Object.fromEntries(items.flatMap(({ id, answer }) => {
    if (answer?.picks.includes("change") && !answer.comment && !answer.notes?.length) return [[id, "Say what to change, or put a comment on it."]];
    if (answer?.notes?.some((note) => note.tag === "question" && !note.comment.trim())) return [[id, "One comment is marked Question. Write what you want to know."]];
    return [];
  }));
}

const ASKS: Record<ReviewItemType, (count: number) => string> = {
  approve: (count) => count === 1 ? "Yes or no" : `${count} times yes or no`,
  choice: (count) => count === 1 ? "Make a choice" : `Make ${count} choices`,
  rate: (count) => count === 1 ? "Keep or drop it" : `Keep or drop ${count}`,
  text: (count) => count === 1 ? "Answer a question" : `Answer ${count} questions`,
  document: (count) => count === 1 ? "Comment on a text" : `Comment on ${count} texts`,
  compare: (count) => count === 1 ? "Compare versions" : `Compare versions ${count} times`,
  order: (count) => count === 1 ? "Put a list in order" : `Put ${count} lists in order`,
  task: (count) => count === 1 ? "Do one thing" : `Do ${count} things`
};

/** What Max has to do in a round, in a few words. A single choice also says how many options it has. */
export function askText(items: readonly Readonly<{ type: ReviewItemType; options: number; multiple: boolean }>[]): string {
  const [only] = items;
  if (items.length === 1 && only) {
    if (only.type === "choice") return only.multiple ? `Pick any of ${only.options}` : `Pick 1 of ${only.options}`;
    if (only.type === "compare") return `Compare ${only.options} versions`;
    if (only.type === "order") return `Put ${only.options} in order`;
  }
  const types = [...new Set(items.map((item) => item.type))];
  if (types.length > 2) return `${items.length} things to answer`;
  const [first = "", second] = types.map((type) => ASKS[type](items.filter((item) => item.type === type).length));
  return second ? `${first}, ${second[0]!.toLowerCase()}${second.slice(1)}` : first;
}

export function isStuck(round: Pick<ReviewRoundSummary, "state" | "sentAt">, now: number) {
  return (round.state === "sent" || round.state === "delivered") && round.sentAt !== undefined && now - Date.parse(round.sentAt) > STUCK_AFTER_MS;
}

export function isWaiting(round: Pick<ReviewRoundSummary, "state" | "later">) {
  return round.state === "open" && !round.later;
}

export function answerLabel(item: Pick<ReviewItem, "options" | "parts">, answer: ReviewAnswer): string {
  const label = (id: string) => item.options.find((option) => option.id === id)?.label ?? id;
  const names = answer.picks.map((pick) => pick === NEEDS_CONTEXT ? "Needs more context" : pick === NONE_OF_THESE ? "None of these" : label(pick));
  const mixed = (item.parts ?? []).flatMap((part) => answer.versions?.[part.id] ? [`${part.label}: ${label(answer.versions[part.id]!)}`] : []);
  const pictures = answer.pictures?.length ?? 0;
  const notes = answer.notes?.length ?? 0;
  return [names.join(", "), ...mixed, answer.order?.map((id, index) => `${index + 1}. ${label(id)}`).join(", ") ?? "", answer.later ? `Not now: ${answer.later.map(label).join(", ")}` : "", answer.score === undefined ? "" : `${answer.score}/10`, notes ? `${notes} ${notes === 1 ? "comment" : "comments"}` : "", pictures ? `${pictures} ${pictures === 1 ? "file" : "files"}` : ""].filter(Boolean).join(" · ");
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

/** A picture or video Max adds to an answer. */
export function parseOwnImage(bytes: Uint8Array): ReviewImage {
  if (bytes.length > MAX_OWN_IMAGE_BYTES) throw new ReviewInputError("This file is larger than 10 MB.");
  const contentType = imageType(bytes);
  if (!contentType) throw new ReviewInputError("Use a PNG, JPEG, WebP or GIF picture, or an MP4 or WebM video.");
  return { contentType, bytes };
}

function parseImage(value: unknown, where: string): ReviewImage | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new ReviewInputError(`${where}.image must be base64.`);
  const bytes = new Uint8Array(Buffer.from(value, "base64"));
  const contentType = imageType(bytes);
  if (!contentType) throw new ReviewInputError(`${where}.image must be a PNG, JPEG, WebP or GIF, or an MP4 or WebM video.`);
  if (bytes.length > (isVideo(contentType) ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) throw new ReviewInputError(`${where}.image is larger than ${isVideo(contentType) ? "8 MB" : "2 MB"}.`);
  return { contentType, bytes };
}

/** Reads the type from the bytes, so a page can never be stored and served as an image or video. */
function imageType(bytes: Uint8Array): string | undefined {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  // HEIC and AVIF pictures and QuickTime files have the same start with another brand.
  if (/^.{4}ftyp(iso[2-9m]|mp4[12]|avc1|M4V |MSNV|dash)/s.test(head)) return "video/mp4";
  if (head.startsWith("\x1a\x45\xdf\xa3") && Buffer.from(bytes.subarray(0, 64)).includes("webm")) return "video/webm";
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
  return exactText(typeof value === "string" ? value.trim() : value, name, maximum);
}

/** Keeps the spaces at both ends, because they can be all that a suggested edit changes. */
function exactText(value: unknown, name: string, maximum: number): string {
  if (typeof value !== "string") throw new ReviewInputError(`${name} must be text.`);
  if (value.length > maximum) throw new ReviewInputError(`${name} is longer than ${maximum} characters.`);
  // PostgreSQL cannot store a NUL character or half of an emoji.
  if (/[\0\p{Surrogate}]/u.test(value)) throw new ReviewInputError(`${name} contains a character that cannot be saved. Remove it, or type the text again.`);
  return value;
}

function webAddress(value: unknown, name: string): string | undefined {
  const raw = optionalText(value, name, 2048);
  if (!raw) return undefined;
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) throw new ReviewInputError(`${name} must be a full http or https address.`);
  return url.toString();
}
