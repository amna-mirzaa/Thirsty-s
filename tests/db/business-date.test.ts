import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { withDb } from "./helpers";

async function businessDate(db: Client, at: string, tz: string, cutoff: number): Promise<string> {
  const { rows } = await db.query(
    "select public.business_date_for($1::timestamptz, $2, $3)::text as d",
    [at, tz, cutoff],
  );
  return rows[0].d;
}

describe("business date in the store timezone", () => {
  it("uses the store's local date, not UTC", () =>
    withDb(async (db) => {
      // 11 PM in Chicago on 20 Dec is already 21 Dec in UTC.
      expect(await businessDate(db, "2026-12-21T05:00:00Z", "America/Chicago", 0)).toBe("2026-12-20");
    }));

  it("counts a closing before the cutoff hour for the previous day", () =>
    withDb(async (db) => {
      // 3:59 AM local, cutoff 4 AM -> previous day.
      expect(await businessDate(db, "2026-12-21T09:59:00Z", "America/Chicago", 4)).toBe("2026-12-20");
      // 4:00 AM local -> new day.
      expect(await businessDate(db, "2026-12-21T10:00:00Z", "America/Chicago", 4)).toBe("2026-12-21");
    }));

  it("handles daylight-saving changes", () =>
    withDb(async (db) => {
      // 8 Mar 2026: US clocks spring forward at 2 AM. 1:30 AM CST (07:30Z) is before the cutoff.
      expect(await businessDate(db, "2026-03-08T07:30:00Z", "America/Chicago", 4)).toBe("2026-03-07");
      // 4:30 AM CDT (09:30Z) is after it.
      expect(await businessDate(db, "2026-03-08T09:30:00Z", "America/Chicago", 4)).toBe("2026-03-08");
      // 1 Nov 2026: clocks fall back; 1:30 AM happens twice, both before the cutoff.
      expect(await businessDate(db, "2026-11-01T06:30:00Z", "America/Chicago", 4)).toBe("2026-10-31");
      expect(await businessDate(db, "2026-11-01T07:30:00Z", "America/Chicago", 4)).toBe("2026-10-31");
    }));

  it("reads the timezone and cutoff from store settings", () =>
    withDb(async (db) => {
      await db.query(
        "update public.store_settings set timezone = 'America/Los_Angeles', business_day_cutoff_hour = 4",
      );
      const { rows } = await db.query(
        "select public.store_business_date('2026-12-21T11:30:00Z')::text as d",
      );
      // 3:30 AM in Los Angeles -> previous business day.
      expect(rows[0].d).toBe("2026-12-20");
    }));
});
