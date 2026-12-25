import { createServerFn, getGlobalStartContext } from "@tanstack/react-start";
import { requirePlatformSession } from "../../platform/auth/middleware.js";
import { normalizeSlug, parseShortLinkInput } from "./domain.js";

function runtime() {
  const current = getGlobalStartContext()?.runtime;
  if (!current) throw new Error("Links runtime is unavailable.");
  return current;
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
  .validator((input: { currentSlug: unknown } & LinkFields) => input)
  .handler(({ data }) => runtime().shortLinks.update(normalizeSlug(data.currentSlug), parseShortLinkInput(data, runtime().publicOrigin)));

export const deleteShortLink = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { slug: unknown }) => ({ slug: normalizeSlug(input.slug) }))
  .handler(async ({ data }) => {
    if (!await runtime().shortLinks.delete(data.slug)) throw new Error("This link no longer exists.");
  });
