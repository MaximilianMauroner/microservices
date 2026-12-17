import { formatDateTime } from "../../../platform/ui/lib/format-date.js";

export function resolveBrowserLink(href: string, publicOrigin: string) {
  const destination = new URL(href);
  return destination.origin === new URL(publicOrigin).origin ? `${destination.pathname}${destination.search}${destination.hash}` : href;
}

export function formatTimestamp(value: string) {
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return value;
  return formatDateTime(timestamp);
}
