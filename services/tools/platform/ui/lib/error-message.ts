/**
 * Signs of a message meant for developers, not people: runtime and network errors, parser output, SQL,
 * stack frames, and markup. A message with any of them is replaced by the product's fallback.
 */
const TECHNICAL = [
  /\b(?:Type|Reference|Syntax|Range|Internal|Network|Abort|Eval|URI)Error\b/,
  /\bfailed to fetch\b|\bfetch failed\b|\bload failed\b|\bnetwork ?error\b|\bnetwork request\b/i,
  /\bE(?:CONN\w+|TIMEDOUT|AI_AGAIN|PIPE|NOTFOUND|HOSTUNREACH)\b/,
  /\bunexpected (?:token|end of)\b|\bis not valid JSON\b|\bJSON\.parse\b/i,
  /\b(?:undefined|null|NaN)\b|\b[Cc]annot read propert/,
  /\b(?:relation|column|constraint|duplicate key|violates|syntax error at|deadlock|postgres|SQLSTATE)\b/i,
  /\bat \S+ \(|\bat (?:async )?\S+:\d+:\d+/,
  /[<>{}`]|:\/\//,
  /\bstatus(?: code)? \d{3}\b|\bHTTP \d{3}\b/i
];

/** A message people can act on: one sentence-like line of reasonable length with nothing technical in it. */
function readable(message: string): boolean {
  const text = message.trim();
  return text.length > 0 && text.length <= 300 && !/[\r\n]/.test(text) && /[.!?…]["”“»«)]?$/.test(text) && !TECHNICAL.some((pattern) => pattern.test(text));
}

/** The message inside an error: the first validation issue of a JSON list, a JSON body's `message`, or the plain text. */
function messageIn(error: unknown): string | undefined {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : undefined;
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (first && typeof first === "object" && typeof (first as { message?: unknown }).message === "string") return (first as { message: string }).message;
    return undefined;
  } catch {
    return raw;
  }
}

/**
 * The message to show for a failed change. A server's own sentence, such as "This kitchen does not exist.",
 * passes through. Network failures, parser errors, and other technical text become `fallback`, which the
 * product writes in its own words and language.
 */
export function safeErrorMessage(error: unknown, fallback: string): string {
  const message = messageIn(error)?.trim();
  return message && readable(message) ? message : fallback;
}
