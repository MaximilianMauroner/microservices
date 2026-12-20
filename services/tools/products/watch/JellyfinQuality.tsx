import { CONVERSION_RATES, setStreamLimit, useJellyfinSession, useStreamLimit } from "./jellyfin.js";

export function JellyfinQuality({ server }: { server?: string }) {
  const session = useJellyfinSession();
  const limit = useStreamLimit(session);
  if (!session || (server && session.server !== server)) return null;
  return (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span>Jellyfin quality<span className="block text-xs text-muted-foreground">Only for you on this device</span></span>
      <select className="h-10 rounded-md border bg-background px-2 sm:h-9" aria-label="Jellyfin quality" value={limit ?? "auto"}
        onChange={event => setStreamLimit(session, event.target.value)}>
        <option value="auto">Auto</option>
        {CONVERSION_RATES.map(value => <option key={value} value={value}>Up to {value} Mbps</option>)}
      </select>
    </label>
  );
}
