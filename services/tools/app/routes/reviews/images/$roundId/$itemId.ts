import { createFileRoute } from "@tanstack/react-router";
import { reviewImage } from "../../../../../products/reviews/image-handler.js";

export const Route = createFileRoute("/reviews/images/$roundId/$itemId")({ server: { handlers: { GET: reviewImage } } });
