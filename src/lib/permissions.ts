import type { AppRole } from "@/lib/auth";

/**
 * What each role may do, mirroring the permissions table in the plan. The
 * database enforces the same rules with row-level security and checked
 * functions; this module only decides what to show and fails fast in
 * server actions.
 */
export type Action =
  | "manage_staff"
  | "manage_settings"
  | "manage_books"
  | "enter_closing"
  | "finalize_closing"
  | "resolve_missing_dates"
  | "correct_closing"
  | "view_reports"
  | "export_reports"
  | "view_audit_log";

const OWNER_ONLY: ReadonlySet<Action> = new Set([
  "manage_staff",
  "manage_settings",
  "manage_books",
  "finalize_closing",
  "resolve_missing_dates",
  "correct_closing",
  "view_reports",
  "export_reports",
  "view_audit_log",
]);

export function can(
  staff: { role: AppRole; canSubmitClosing: boolean } | null,
  action: Action,
): boolean {
  if (!staff) return false;
  if (staff.role === "owner") return true;
  if (OWNER_ONLY.has(action)) return false;
  if (action === "enter_closing") return staff.canSubmitClosing;
  return false;
}
