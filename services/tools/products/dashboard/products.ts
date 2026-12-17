import type { ProductAccent } from "../../platform/ui/product-accent.js";

export type { ProductAccent } from "../../platform/ui/product-accent.js";

export type ProductDefinition = Readonly<{
  id: string;
  name: string;
  description: string;
  href: string;
  access: "private" | "public" | "tailnet";
  accent: ProductAccent;
  monitorId?: string;
  external: boolean;
}>;

/** Product identity and navigation are deployed with the monolith, not stored as runtime data. */
export const products = [
  { id: "publisher", name: "Publisher", description: "Publish durable plans and expiring file links.", href: "/publisher", access: "private", accent: "violet", monitorId: "artifact-publisher", external: false },
  { id: "money", name: "Money", description: "Track accounts, changes, and net worth.", href: "/money", access: "private", accent: "lime", monitorId: "tools-directory", external: false },
  { id: "feedback", name: "Forms", description: "Create forms, share private links, and review responses.", href: "/feedback", access: "private", accent: "rose", monitorId: "tools-directory", external: false },
  { id: "markdown-share", name: "Document Share", description: "Write and share Markdown or LaTeX source together.", href: "/share", access: "public", accent: "rose", monitorId: "markdown-share", external: false },
  { id: "status", name: "Status", description: "Availability, incidents, and heartbeats.", href: "/status", access: "private", accent: "cyan", monitorId: "tools-directory", external: false },
  { id: "network-console", name: "Fleet Hub", description: "Inspect the fleet: machines, services, and network.", href: "https://coding.tailbc92d.ts.net", access: "tailnet", accent: "blue", monitorId: "network-console", external: true }
] as const satisfies readonly ProductDefinition[];

export type ProductId = (typeof products)[number]["id"];
