import { describe, expect, it } from "vitest";
import { can, type Action } from "./permissions";

const ALL: Action[] = [
  "manage_staff",
  "manage_settings",
  "manage_books",
  "enter_closing",
  "finalize_closing",
  "resolve_missing_dates",
  "correct_closing",
  "view_reports",
  "export_reports",
  "view_audit_log",
];

describe("permissions", () => {
  it("lets the owner do everything", () => {
    for (const action of ALL) {
      expect(can({ role: "owner", canSubmitClosing: true }, action)).toBe(true);
    }
  });

  it("lets a cashier only enter closings, and only when allowed", () => {
    const allowed = { role: "cashier" as const, canSubmitClosing: true };
    const notAllowed = { role: "cashier" as const, canSubmitClosing: false };
    for (const action of ALL) {
      expect(can(allowed, action)).toBe(action === "enter_closing");
      expect(can(notAllowed, action)).toBe(false);
    }
  });

  it("denies everything when signed out", () => {
    for (const action of ALL) expect(can(null, action)).toBe(false);
  });
});
