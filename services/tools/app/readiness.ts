export async function checkReadiness(publisher: () => Promise<void>, essential: Promise<void>[]) {
  await Promise.all([...essential, publisher().catch((error: unknown) => {
    console.error(JSON.stringify({ event: "publisher.unavailable", errorType: error instanceof Error ? error.name : "UnknownError" }));
  })]);
}
