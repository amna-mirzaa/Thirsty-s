/**
 * Connection settings for database tests. These point at a LOCAL, disposable
 * PostgreSQL server only. The test database is dropped and recreated on
 * every run, so never point TEST_DATABASE_ADMIN_URL at real data.
 */
export const TEST_DB_NAME = "lottery_test";

export function adminUrl(): string {
  return (
    process.env.TEST_DATABASE_ADMIN_URL ??
    "postgres://postgres:postgres@localhost:5432/postgres"
  );
}

export function testDbUrl(): string {
  const url = new URL(adminUrl());
  url.pathname = `/${TEST_DB_NAME}`;
  return url.toString();
}
