import { useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button.js";
import { AppShell } from "./app-shell.js";
import { PageHeader } from "./page-header.js";

/**
 * Shared fallback when a route loader or render fails. It keeps the navigation, says what happened in plain words,
 * and offers one retry, instead of the framework's unstyled error text.
 */
export function RouteErrorPage({ reset }: ErrorComponentProps) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    try {
      reset();
      await router.invalidate();
    } finally {
      setRetrying(false);
    }
  };
  return (
    <>
      <AppShell product="Tools" />
      <main id="main" className="tools-page">
        <PageHeader title="This page could not load" facts="Something went wrong while opening it." />
        <section role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-4 text-sm ring-1 ring-[color:var(--surface-border)]">
          <p className="text-muted-foreground">Try again in a moment. If it keeps failing, use Report a bug or idea.</p>
          <Button type="button" variant="outline" size="sm" disabled={retrying} onClick={() => void retry()}>
            <RotateCw className={retrying ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden="true" />
            {retrying ? "Retrying…" : "Try again"}
          </Button>
        </section>
      </main>
    </>
  );
}
