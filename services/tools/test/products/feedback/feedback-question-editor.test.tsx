import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  FeedbackQuestionEditor,
  addFeedbackFollowUpQuestions,
  addFeedbackQuestion,
  changeFeedbackQuestionKind,
  moveFeedbackQuestion,
  feedbackQuestionsForSave,
} from "../../../products/feedback/question-editor.js";
import type { FeedbackQuestion } from "../../../products/feedback/domain.js";

describe("manual feedback question editor", () => {
  it("creates stable unique IDs and the required choice slots", () => {
    const first = addFeedbackQuestion([], "short_text");
    const second = addFeedbackQuestion(first, "choice");

    expect(first[0]).toMatchObject({ id: "question_1", kind: "short_text", prompt: "" });
    expect(second[1]).toMatchObject({ id: "question_2", kind: "choice", options: ["", ""] });
  });

  it("adds optional follow-up, meeting, and contact questions in the form language", () => {
    const questions = addFeedbackFollowUpQuestions([], "en");
    expect(questions.map((question) => question.id)).toEqual(["follow_up", "follow_up_contact", "follow_up_context"]);
    expect(questions[0]?.options).toEqual(["No, thanks", "A follow-up question", "A meeting"]);
    expect(addFeedbackFollowUpQuestions(questions, "en")).toBe(questions);
    expect(addFeedbackFollowUpQuestions([], "de")[0]?.options).toEqual(["Nein, danke", "Eine Rückfrage", "Ein Treffen"]);
    const existing = [{ id: "follow_up", kind: "choice", prompt: "Contact me?", options: ["No", "Yes"] }] satisfies readonly FeedbackQuestion[];
    const expanded = addFeedbackFollowUpQuestions(existing, "en");
    expect(expanded[0]?.options).toEqual(["No", "Yes", "A follow-up question", "A meeting"]);
    expect(expanded.map((question) => question.id)).toEqual(["follow_up", "follow_up_contact", "follow_up_context"]);
  });

  it("changes type without changing the response key", () => {
    const question = { id: "question_1", kind: "short_text", prompt: "What happened?" } satisfies FeedbackQuestion;

    expect(changeFeedbackQuestionKind(question, "choice")).toEqual({
      id: "question_1",
      kind: "choice",
      prompt: "What happened?",
      options: ["", ""],
    });
  });

  it("restores choice options after editing both text kinds without saving them as text options", () => {
    const choice = { id: "color", kind: "choice", prompt: "Color?", options: ["Red", "Green", "Blue"] } satisfies FeedbackQuestion;
    const short = changeFeedbackQuestionKind(choice, "short_text");
    const long = changeFeedbackQuestionKind({ ...short, prompt: "Favorite color?" }, "long_text");
    expect(feedbackQuestionsForSave([long])).toEqual([{ id: "color", kind: "long_text", prompt: "Favorite color?" }]);
    expect(changeFeedbackQuestionKind(long, "choice")).toEqual({ ...choice, prompt: "Favorite color?" });
  });

  it("reorders questions without changing their IDs", () => {
    const questions = [
      { id: "first", kind: "short_text", prompt: "First" },
      { id: "second", kind: "long_text", prompt: "Second" },
    ] satisfies readonly FeedbackQuestion[];

    expect(moveFeedbackQuestion(questions, 1, -1).map(({ id }) => id)).toEqual(["second", "first"]);
  });
});
