import { useCallback, useEffect, useRef, useState } from "react";
import type { RoomAction, RoomState } from "./domain.js";

export type RoomView = { token: string; version: number; expiresAt: number; state: RoomState; serverNow: number };
export class RoomRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "RoomRequestError"; }
}

export async function roomRequest(path: string, init: RequestInit = {}): Promise<RoomView> {
  const response = await fetch(`/api/watch/rooms${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init.headers },
    signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(40_000)]) : AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!response.ok) throw new RoomRequestError(response.status, body?.error?.message ?? "The room could not be reached.");
  return body as unknown as RoomView;
}

/** Follows one room: loads it, waits for each change, and sends actions. */
export function useRoom(token: string) {
  const [room, setRoom] = useState<RoomView | null>(null);
  const [gone, setGone] = useState(false);
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const version = useRef(-1);
  /** Server clock minus this browser's clock, so every viewer computes the same position. */
  const clockOffset = useRef(0);

  const accept = useCallback((view: RoomView, sentAt: number) => {
    const receivedAt = Date.now();
    clockOffset.current = view.serverNow - (sentAt + receivedAt) / 2;
    if (view.version < version.current) return;
    version.current = view.version;
    setRoom(view);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const path = `/${encodeURIComponent(token)}`;
    void (async () => {
      while (!controller.signal.aborted) {
        const sentAt = Date.now();
        try {
          const query = version.current < 0 ? "" : `/updates?version=${version.current}`;
          accept(await roomRequest(`${path}${query}`, { signal: controller.signal }), sentAt);
          setOffline(false);
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof RoomRequestError && error.status === 404) { setGone(true); return; }
          setOffline(true);
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      }
    })();
    return () => controller.abort();
  }, [token, accept]);

  const send = useCallback(async (action: RoomAction): Promise<boolean> => {
    const sentAt = Date.now();
    try {
      accept(await roomRequest(`/${encodeURIComponent(token)}/actions`, { method: "POST", body: JSON.stringify(action) }), sentAt);
      setNotice(null);
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "That did not work. Try again.");
      return false;
    }
  }, [token, accept]);

  return { room, gone, offline, notice, send, clockOffset };
}
