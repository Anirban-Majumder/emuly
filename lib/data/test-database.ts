import { DatabaseSync } from "node:sqlite";
import type { Client } from "@libsql/client";
import { migrate, openDatabase } from "./database.ts";
import { migrateHosted } from "./hosted-migrations.ts";

/**
 * Test support: databases with the current schema, without running every migration again for each test.
 * All migrations take 20 to 40 ms, and longer on a disk, because each one commits alone. The first call in a
 * process runs the real migrations. Later calls copy the result. Tests of the migrations do not use this file.
 */
let replay: string | undefined;

/** The same end state as `migrateHosted` on an empty database. */
export async function migrateForTest(client: Client): Promise<void> {
  if (replay) return client.executeMultiple(replay);
  await migrateHosted(client);
  replay = await dump(client);
}

let template: DatabaseSync | undefined;

/** The same end state as `openDatabase` on a new file. */
export function openTestDatabase(filename: string): DatabaseSync {
  if (!template) migrate(template = new DatabaseSync(":memory:"));
  template.prepare("VACUUM INTO ?").run(filename);
  return openDatabase(filename);
}

/** SQL that makes the same schema and rows. Triggers come last, so the row inserts do not start them. */
async function dump(client: Client): Promise<string> {
  const objects = (await client.execute(`SELECT type, name, sql FROM sqlite_master
    WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type != 'table', rowid`)).rows;
  const tables: string[] = [], rows: string[] = [], rest: string[] = [];
  for (const { type, name, sql } of objects) {
    if (type !== "table") { rest.push(`${sql};`); continue; }
    tables.push(`${sql};`);
    const columns = (await client.execute(`SELECT name FROM pragma_table_info('${name}')`)).rows.map(row => `quote("${row.name}")`);
    for (const row of (await client.execute(`SELECT ${columns.join(" || ', ' || ")} AS line FROM "${name}"`)).rows) {
      rows.push(`INSERT INTO "${name}" VALUES (${row.line});`);
    }
  }
  return ["BEGIN;", ...tables, ...rows, ...rest, "COMMIT;"].join("\n");
}
