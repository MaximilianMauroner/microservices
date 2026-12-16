import { Link } from "@tanstack/react-router";
import { AppShell } from "./app-shell.js";
import { PageHeader } from "./page-header.js";
import { buttonVariants } from "./ui/button.js";

/**
 * Shared page for an address that leads nowhere, such as an old bookmark or a mistyped link. It keeps the
 * navigation and points back to the dashboard, instead of the framework's bare "Not Found" text.
 */
export function RouteNotFoundPage() {
  return (
    <>
      <AppShell product="Tools" />
      <main id="main" className="tools-page">
        <PageHeader title="This page does not exist" facts="The link may be old or mistyped." />
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-4 text-sm ring-1 ring-[color:var(--surface-border)]">
          <p className="text-muted-foreground">Go back to the dashboard to find the tool you need.</p>
          <Link to="/" className={buttonVariants({ variant: "outline", size: "sm" })}>Open the dashboard</Link>
        </section>
      </main>
    </>
  );
}
