import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { adminUrl, TEST_DB_NAME, testDbUrl } from "./config";

const root = path.resolve(__dirname, "../..");

/**
 * Creates a fresh test database and applies the Supabase stub plus every
 * migration in supabase/migrations, in filename order. Fails loudly if any
 * migration fails, so a broken migration can never be reported as passing.
 */
export default async function setup() {
  const admin = new Client({ connectionString: adminUrl() });
  await admin.connect();
  try {
    await admin.query(
      `select pg_terminate_backend(pid) from pg_stat_activity
        where datname = $1 and pid <> pg_backend_pid()`,
      [TEST_DB_NAME],
    );
    await admin.query(`drop database if exists ${TEST_DB_NAME}`);
    await admin.query(`create database ${TEST_DB_NAME}`);
  } finally {
    await admin.end();
  }

  const db = new Client({ connectionString: testDbUrl() });
  await db.connect();
  try {
    const stub = await readFile(path.join(__dirname, "supabase-stub.sql"), "utf8");
    await db.query(stub);

    const dir = path.join(root, "supabase", "migrations");
    const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      const sql = await readFile(path.join(dir, file), "utf8");
      try {
        await db.query(sql);
      } catch (err) {
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    await db.end();
  }
}
