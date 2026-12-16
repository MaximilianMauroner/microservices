export async function moneyForm<Result>(url: string, form: FormData): Promise<Result> {
  return moneyFetch<Result>(url, { body: form });
}
export async function moneyJson<Result = { ok: true }>(
  url: string,
  value: Record<string, unknown>,
  method = "POST",
): Promise<Result> {
  return moneyFetch<Result>(url, {
    method,
    body: JSON.stringify(value),
    headers: { "Content-Type": "application/json" },
  });
}
async function moneyFetch<Result>(
  url: string,
  init: Pick<RequestInit, "body" | "headers" | "method">,
): Promise<Result> {
  return moneyResponse<Result>(await fetch(url, { method: "POST", ...init }));
}
export async function moneyGet<Result>(url: string): Promise<Result> {
  return moneyResponse<Result>(await fetch(url));
}
export async function moneyDelete<Result = { ok: true }>(
  url: string,
): Promise<Result> {
  return moneyResponse<Result>(await fetch(url, { method: "DELETE" }));
}
/**
 * The body of a Money response, or an error with the server's own message. A proxy or crash can answer with an
 * HTML page instead of JSON, so an unreadable body becomes a plain sentence rather than a parser error.
 */
async function moneyResponse<Result>(response: Response): Promise<Result> {
  const body = (await response.json().catch(() => undefined)) as { message?: unknown } | Result | undefined;
  if (!response.ok) {
    const message = (body as { message?: unknown } | undefined)?.message;
    throw new Error(typeof message === "string" ? message : "Money could not finish this. Try again in a moment.");
  }
  if (body === undefined) throw new Error("Money sent an unreadable answer. Reload the page and try again.");
  return body as Result;
}
