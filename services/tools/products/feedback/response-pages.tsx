import { useEffect, useState } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import type { SubmissionPage } from "./domain.js";
import { getOlderFeedbackResponses } from "./server-functions.js";
import { message } from "./ui-parts.js";

export function useResponsePages({ submissions, nextCursor }: SubmissionPage, formId?: string) {
  const [page, setPage] = useState<SubmissionPage>({ submissions, nextCursor });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => { setPage({ submissions, nextCursor }); }, [submissions, nextCursor]);

  async function more() {
    const cursor = page.nextCursor;
    if (!cursor || loading) return;
    setLoading(true);
    setError(undefined);
    try {
      const older = await getOlderFeedbackResponses({ data: { formId, cursor } });
      setPage(current => current.nextCursor === cursor
        ? { submissions: [...current.submissions, ...older.submissions], nextCursor: older.nextCursor }
        : current);
    } catch (caught) { setError(message(caught)); }
    finally { setLoading(false); }
  }
  const loadMore = page.nextCursor ? <div className="p-2 text-center">
    {error ? <p role="alert">{error}</p> : null}
    <Button variant="outline" disabled={loading} onClick={() => void more()}>{loading ? "Loading…" : "Load older responses"}</Button>
  </div> : null;
  return { responses: page.submissions, setPage, loadMore };
}
