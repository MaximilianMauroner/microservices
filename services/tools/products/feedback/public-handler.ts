import type { PlatformRouteInput } from "../../platform/route-handlers.js";
import { FeedbackValidationError, parseFeedbackShareDays, validateFeedbackAnswers } from "./domain.js";
import { readBoundedBody, RequestBodyTooLargeError } from "../../platform/request-body.js";
import { clientAddress, createRateLimit } from "../../platform/security/rate-limit.js";

const MAXIMUM_BODY_BYTES = 32 * 1024;
const allowSubmission = createRateLimit({ limit: 10, windowMs: 10 * 60 * 1000 });

export async function submitPublicFeedback({ request, context, params }: PlatformRouteInput) {
  const wantsJson = request.headers.get("accept")?.includes("application/json") ?? false;
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("application/x-www-form-urlencoded")) return json({ error: "invalid_content_type" }, 415);
  try {
    const body = await readBoundedBody(request, MAXIMUM_BODY_BYTES);
    if (!body) throw new FeedbackValidationError("invalid_request", "The request body is missing.");
    const fields = new URLSearchParams(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (fields.get("website")) return submissionResult(params.token, true, undefined, undefined, undefined, wantsJson);
    const form = await context.runtime.feedback.getPublicForm(params.token);
    if (!form) return notFound();
    if (!allowSubmission(`${params.token}:${clientAddress(request)}`)) {
      return wantsJson ? json({ error: "rate_limited" }, 429) : submissionResult(params.token, false, "rate_limited");
    }
    const entries: Record<string, FormDataEntryValue> = {};
    const shareDays = parseFeedbackShareDays(fields.get("__share_days"));
    for (const [key, value] of fields) if (key !== "__share_days") entries[key] = value;
    const answers = validateFeedbackAnswers(form.questions, entries);
    const created = await context.runtime.feedback.createSubmission(form, answers, form.questions, shareDays);
    return submissionResult(params.token, true, undefined, created.shareToken, created.shareExpiresAt, wantsJson, form.language);
  } catch (error) {
    if (error instanceof FeedbackValidationError) {
      if (wantsJson) return json({ error: error.code, field: error.field }, 400);
      return submissionResult(params.token, false, error.code);
    }
    if (error instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return submissionResult(params.token, false, "submission_failed", undefined, undefined, wantsJson);
  }
}

function submissionResult(token: string, submitted: boolean, error?: string, shareToken?: string, shareExpiresAt?: string, wantsJson = false, locale?: string) {
  if (wantsJson && !submitted) return json({ error: error ?? "invalid_request" }, 400);
  const query = new URLSearchParams(submitted ? { locale: locale === "de" ? "de" : "en" } : { error: error ?? "invalid_request" });
  if (submitted && shareToken && shareExpiresAt) { query.set("share", shareToken); query.set("expires", shareExpiresAt); }
  const location = submitted ? `/feedback/confirmation?${query}` : `/feedback/f/${encodeURIComponent(token)}?${query}`;
  if (wantsJson) return json({ location }, 200);
  return new Response(null, { status: 303, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", Location: location } });
}
function notFound() { return new Response("Feedback form not found.", { status: 404, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } }); }
function json(body: unknown, status: number) { return new Response(JSON.stringify(body), { status, headers: { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" } }); }
