import postgres from "postgres";
import { runMigrations } from "./migrate";

/**
 * Drops everything in the test database and applies every migration.
 * Refuses any database whose name does not end in "_test", so it can't wipe dev data.
 */
export async function resetTestDatabase(url: string): Promise<void> {
  const name = new URL(url).pathname.slice(1);
  if (!name.endsWith("_test")) {
    throw new Error(`Refusing to reset "${name}": test database names must end in _test`);
  }
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS public CASCADE;
      DROP SCHEMA IF EXISTS drizzle CASCADE;
      CREATE SCHEMA public;
    `);
  } finally {
    await sql.end({ timeout: 5 });
  }
  await runMigrations(url);
}
