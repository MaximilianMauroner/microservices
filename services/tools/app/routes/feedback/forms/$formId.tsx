import { createFileRoute } from "@tanstack/react-router";
import { FeedbackFormPage } from "../../../../products/feedback/form-page.js";
import { getFeedbackFormPage } from "../../../../products/feedback/server-functions.js";
import { requireProductSession } from "../../../../platform/auth/session.js";

export const Route = createFileRoute("/feedback/forms/$formId")({
  beforeLoad: ({ location }) => requireProductSession(location.href, "feedback"),
  loader: ({ params }) => getFeedbackFormPage({ data: { formId: params.formId } }),
  component: () => <FeedbackFormPage key={Route.useParams().formId} {...Route.useLoaderData()} />
});
