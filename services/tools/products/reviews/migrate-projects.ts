import type postgres from "postgres";

/** T3 threads whose rounds carry a wrong name, because the API did not accept a round without a project. */
const PROJECT_OF_THREAD: readonly Readonly<{ thread: string; project: string | null }>[] = [
  // The birthday game was made outside a repository.
  { thread: "mcp:launch:7c0207e3cb5656fbc511869c40912a60302f6c3329d532b569ded2fd5caa6e8e", project: null },
  // The thread that built Reviews tried it out under the names of other repositories.
  { thread: "011cb8d0-9f4e-44de-a7cb-dc3f0f7fbae6", project: "microservices" }
];

/** Lets a round have no project and corrects the older rounds. It runs once: afterwards the column is already nullable. */
export async function migrateReviewProjects(database: postgres.Sql) {
  await database.begin(async (sql) => {
    const [required] = await sql`select 1 from information_schema.columns
      where table_schema = 'tools' and table_name = 'review_rounds' and column_name = 'project' and is_nullable = 'NO'`;
    if (!required) return;
    await sql`alter table tools.review_rounds alter column project drop not null`;
    for (const { thread, project } of PROJECT_OF_THREAD) {
      const { count } = await sql`update tools.review_rounds set project = ${project} where thread = ${thread}`;
      console.log(JSON.stringify({ event: "reviews.projects.backfill", project, rounds: count }));
    }
  });
}
