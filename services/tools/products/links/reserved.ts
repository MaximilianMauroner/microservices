import type { ShortLinkInput } from "./domain.js";

/**
 * Slugs reserved in code. Each deploy's schema push creates a missing one, paused, and never changes an
 * existing row, so the target set at /links survives deploys. A deleted reserved slug returns on the next
 * deploy; pause it instead, or remove it from this list.
 */
export const RESERVED_SHORT_LINKS: readonly ShortLinkInput[] = [
  { slug: "nat27_wow", targetUrl: "https://tools.mauroner.net/", note: "Reserved. Set the real address, then turn it on.", enabled: false }
];
