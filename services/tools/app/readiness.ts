/** Optional probes cannot delay essential readiness or pile up during an outage. */
const probing = new WeakSet<() => Promise<void>>();
export async function checkReadiness(publisher: () => Promise<void>, essential: Promise<void>[]) {
  if (!probing.has(publisher)) {
    probing.add(publisher);
    void Promise.resolve().then(publisher).catch((error: unknown) => {
      console.error(JSON.stringify({ event: "publisher.unavailable", errorType: error instanceof Error ? error.name : "UnknownError" }));
    }).finally(() => probing.delete(publisher));
  }
  await Promise.all(essential);
}
