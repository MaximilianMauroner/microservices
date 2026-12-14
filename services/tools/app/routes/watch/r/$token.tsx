import { createFileRoute } from "@tanstack/react-router";
import { RoomPage } from "../../../../products/watch/App.js";

function Room() {
  const { token } = Route.useParams();
  return <RoomPage key={token} token={token} />;
}

export const Route = createFileRoute("/watch/r/$token")({ component: Room });
