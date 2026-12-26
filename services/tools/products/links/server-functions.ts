import { createServerFn, getGlobalStartContext } from "@tanstack/react-start";
import { requirePlatformSession } from "../../platform/auth/middleware.js";
import { normalizeSlug, parseShortLinkInput, parseShortLinkUpdate, ShortLinkInputError } from "./domain.js";

function runtime() {
  const current = getGlobalStartContext()?.runtime;
  if (!current) throw new Error("Links runtime is unavailable.");
  return current;
}

/** Which link the page showed. A page from before this check does not send it and has to reload. */
function parseCreatedAt(value: unknown): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw new ShortLinkInputError("This page is out of date. Reload it and try again.");
  return value;
}

type LinkFields = { slug: unknown; targetUrl: unknown; note?: unknown; enabled?: unknown; publishAt?: unknown };

/** Only the admin manages short links. The redirects themselves are public. */
export const getShortLinks = createServerFn({ method: "GET" })
  .middleware([requirePlatformSession])
  .handler(async () => ({ links: await runtime().shortLinks.list(), publicOrigin: runtime().publicOrigin }));

export const createShortLink = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: LinkFields) => input)
  .handler(({ data }) => runtime().shortLinks.create(parseShortLinkInput(data, runtime().publicOrigin)));

export const updateShortLink = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { currentSlug: unknown; createdAt: unknown } & LinkFields) => input)
  .handler(({ data }) => runtime().shortLinks.update(normalizeSlug(data.currentSlug), parseShortLinkUpdate(data, runtime().publicOrigin), parseCreatedAt(data.createdAt)));

export const setShortLinkEnabled = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { slug: unknown; createdAt: unknown; enabled: unknown }) => {
    if (typeof input.enabled !== "boolean") throw new Error("Choose whether the link is on.");
    return { slug: normalizeSlug(input.slug), createdAt: parseCreatedAt(input.createdAt), enabled: input.enabled };
  })
  .handler(({ data }) => runtime().shortLinks.setEnabled(data.slug, data.enabled, data.createdAt));

export const deleteShortLink = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { slug: unknown; createdAt: unknown }) => ({ slug: normalizeSlug(input.slug), createdAt: parseCreatedAt(input.createdAt) }))
  .handler(async ({ data }) => {
    if (!await runtime().shortLinks.delete(data.slug, data.createdAt)) throw new Error("This link no longer exists.");
  });
