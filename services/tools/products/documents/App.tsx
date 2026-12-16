import { shareRequest, documentRequest } from "./transport.js";
import type { PublicDocument, DocumentSnapshot } from "./types.js";
import { useEffect, useState } from "react";
import { PageHeader } from "../../platform/ui/components/page-header.js";
import { favicons } from "../../platform/ui/favicons.js";

import { CollaborativeWorkspace } from "./collaborative-workspace";
import {
  documentPath,
  formatExpiry,
  initialSource,
  type DocumentFormat,
  normalizeFilename,
  parseDocumentRoute,
} from "./lib";
import { useTheme } from "../../platform/ui/components/theme-provider.js";
import { Segmented } from "../../platform/ui/components/segmented.js";
import { THEME_OPTIONS } from "../../platform/ui/lib/theme-options.js";
import { ShareError } from "./types.js";
import {
  forgetRecentDocument,
  readRecentDocuments,
  rememberRecentDocument,
  type RecentDocument,
} from "./recent-documents";

export function App() {
  const route = parseDocumentRoute(window.location.pathname);
  return route ? (
    <DocumentPage routeToken={route.token} />
  ) : (
    <LandingPage />
  );
}

function LandingPage() {

  const [name, setName] = useState("notes");
  const [format, setFormat] = useState<DocumentFormat>("markdown");
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { theme: themeChoice, setTheme: setThemeChoice } = useTheme();
  const [recentDocuments, setRecentDocuments] =
    useState<RecentDocument[]>(readRecentDocuments);

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const filename = normalizeFilename(name, format);
    setIsCreating(true);
    setError(null);

    try {
      const created = await shareRequest<PublicDocument>("", { method: "POST", body: JSON.stringify({
        requestId: crypto.randomUUID(),
        filename,
        markdown: initialSource(filename, format),
        format,
      }) });
      rememberRecentDocument({
        token: created.token,
        filename: created.filename,
        expiresAt: created.expiresAt,
        lastOpenedAt: Date.now(),
      });
      window.location.assign(documentPath(created.filename, created.token, "/share"));
    } catch (caught) {
      setError(caught instanceof ShareError ? caught.message : "The document could not be created. Check your connection and try again.");
      setIsCreating(false);
    }
  };

  return (
    <main className="landing-shell" data-suite-accent="rose">
      <section className="landing-card">
        <a className="tools-return" href="/">← Tools dashboard</a>
        <div className="share-heading">
          <img className="brand-mark" src={favicons.markdownShare} alt="" />
          <PageHeader title="Document Share" facts="Write together. Share one link." />
        </div>
        <p className="landing-copy">
          Create a Markdown or LaTeX document and edit it together in real time.
          Anyone with the link can open and edit it. No account needed.
        </p>

        <form className="create-form" onSubmit={handleCreate}>
          <h2 className="create-title">New document</h2>
          <fieldset className="document-format">
            <legend>Document format</legend>
            {(["markdown", "latex"] as const).map((choice) => (
              <label key={choice}>
                <input type="radio" name="format" value={choice} checked={format === choice} onChange={() => setFormat(choice)} />
                {choice === "latex" ? "LaTeX" : "Markdown"}
              </label>
            ))}
          </fieldset>
          <label htmlFor="filename">Document name</label>
          <div className="filename-row">
            <input
              id="filename"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="filename-note"
            />
            <button type="submit" disabled={isCreating}>
              {isCreating ? "Opening…" : "Create link"}
            </button>
          </div>
          <p id="filename-note" className="field-note">
            We’ll make the name URL-safe and add {format === "latex" ? ".tex" : ".md"}.
          </p>
          {error ? <p className="form-error">{error}</p> : null}
        </form>

        <div className="theme-control landing-theme">
          <p>Theme</p>
          <Segmented label="Color theme" options={THEME_OPTIONS} value={themeChoice} onValue={setThemeChoice} />
        </div>

        <section
          className="recent-documents"
          aria-labelledby="recent-documents-title"
        >
          <div className="recent-documents-heading">
            <h2 id="recent-documents-title">Your document links</h2>
            <span>Saved in this browser</span>
          </div>
          {recentDocuments.length > 0 ? (
            <ul>
              {recentDocuments.map((document) => (
                <li key={document.token}>
                  <a href={documentPath(document.filename, document.token, "/share")}>
                    <strong>{document.filename}</strong>
                    <span>Expires in {formatExpiry(document.expiresAt)}</span>
                  </a>
                  <button
                    type="button"
                    aria-label={`Remove ${document.filename} from this browser`}
                    onClick={() =>
                      setRecentDocuments(forgetRecentDocument(document.token))
                    }
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="recent-documents-empty">
              Documents you create or open will appear here.
            </p>
          )}
        </section>

        <p className="share-retention">
          Documents expire seven days after the last edit, or 30 days when pinned.
          Markdown has live preview and PDF export. LaTeX is shared as source.
        </p>
      </section>
    </main>
  );
}

type LoadFailure = "unavailable" | "temporary";

function DocumentPage({ routeToken }: { routeToken: string }) {
  const [snapshot, setSnapshot] = useState<DocumentSnapshot | null>();
  const [loadFailure, setLoadFailure] = useState<LoadFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const document = snapshot == null ? snapshot : snapshot.document;
  useEffect(() => {
    const abort = new AbortController();
    setLoadFailure(null);
    setSnapshot(undefined);
    void documentRequest<DocumentSnapshot | null>(routeToken, "", undefined, abort.signal)
      .then(setSnapshot)
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        if (error instanceof ShareError && error.data.code === "DOCUMENT_UNAVAILABLE") setSnapshot(null);
        else setLoadFailure("temporary");
      });
    return () => abort.abort();
  }, [routeToken, attempt]);

  useEffect(() => {
    if (document === null) {
      forgetRecentDocument(routeToken);
    }
  }, [document, routeToken]);

  useEffect(() => {
    if (!document) {
      return;
    }
    const canonicalPath = documentPath(document.filename, document.token, "/share");
    if (window.location.pathname !== canonicalPath) {
      window.history.replaceState(null, "", canonicalPath);
    }
    window.document.title = `${document.filename} · Document Share`;
    rememberRecentDocument({
      token: document.token,
      filename: document.filename,
      expiresAt: document.expiresAt,
      lastOpenedAt: Date.now(),
    });
  }, [document?.expiresAt, document?.filename, document?.token]);

  if (loadFailure === "temporary") {
    return (
      <CenteredStatus
        label="This document could not be opened right now."
        detail="The document service did not respond. Your link still works, so try again in a moment."
        onRetry={() => setAttempt((value) => value + 1)}
      />
    );
  }
  if (document === undefined) {
    return <CenteredStatus label="Opening shared document…" busy />;
  }
  if (document === null) {
    return (
      <CenteredStatus
        label="This link is unavailable."
        detail="The document may have expired or been removed. Ask the person who shared it for a new link."
      />
    );
  }

  return <CollaborativeWorkspace key={routeToken} snapshot={snapshot!} />;
}

function CenteredStatus({
  label,
  detail,
  busy = false,
  onRetry,
}: {
  label: string;
  detail?: string;
  busy?: boolean;
  onRetry?: () => void;
}) {
  return (
    <main className="status-shell" data-suite-accent="rose">
      <div className="status-card" role={busy ? "status" : onRetry ? "alert" : undefined}>
        <img className="status-glyph" src={favicons.markdownShare} alt="" />
        <h1>{label}</h1>
        {detail ? <p>{detail}</p> : null}
        {busy ? null : (
          <div className="status-actions">
            {onRetry ? <button type="button" onClick={onRetry}>Try again</button> : null}
            <a href="/share">Create a new document</a>
          </div>
        )}
      </div>
    </main>
  );
}
