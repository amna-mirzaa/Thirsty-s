/**
 * Closing-sheet rules shared by the closing screen for instant feedback.
 * The database applies the same rules in save_closing and is what decides;
 * nothing computed here is ever saved.
 */

export type SheetLine = {
  book_id: string;
  game_number: string;
  book_number: string;
  price_cents: number;
  ticket_count: number;
  previous_position: number;
  is_book_end: boolean;
  fixed_next: number | null;
  max_next: number;
  status: string;
  next_position: number | null;
  tickets_sold: number | null;
  sales_cents: number | null;
};

export type ClosingSheet = {
  business_date: string;
  today: string;
  is_owner: boolean;
  blocked: string | null;
  gap: { from: string; to: string } | null;
  last_closing: { business_date: string; status: string } | null;
  closing: {
    id: string;
    status: "draft" | "submitted" | "finalized";
    version: number;
    period_start_date: string;
    is_backdated: boolean;
    total_tickets: number | null;
    total_sales_cents: number | null;
    submitted_at: string | null;
    finalized_at: string | null;
  } | null;
  lines: SheetLine[];
};

export type LinePreview =
  | { state: "empty" }
  | { state: "ok"; next: number; sold: number; salesCents: number; remaining: number }
  | { state: "error"; error: string };

/** Parses what was typed in a "next ticket" box: whole numbers only. */
export function parseNext(text: string): number | null | "invalid" {
  const t = text.trim();
  if (t === "") return null;
  if (!/^\d{1,6}$/.test(t)) return "invalid";
  return Number(t);
}

/**
 * What one line will record: tickets sold since the previous official
 * closing (never the cumulative position), sales and tickets left.
 */
export function previewLine(
  line: Pick<SheetLine, "previous_position" | "max_next" | "ticket_count" | "price_cents" | "is_book_end" | "fixed_next">,
  text: string,
): LinePreview {
  const parsed = line.is_book_end ? line.fixed_next : parseNext(text);
  if (parsed === null) return { state: "empty" };
  if (parsed === "invalid") return { state: "error", error: "Whole number only" };
  if (parsed < line.previous_position) {
    return { state: "error", error: `Can't be lower than ${line.previous_position}` };
  }
  if (parsed > line.max_next) {
    return { state: "error", error: `Can't be more than ${line.max_next}` };
  }
  const sold = parsed - line.previous_position;
  return {
    state: "ok",
    next: parsed,
    sold,
    salesCents: sold * line.price_cents,
    remaining: line.ticket_count + 1 - parsed,
  };
}

export const CLOSING_STATUS_LABELS = {
  draft: "Draft",
  submitted: "Waiting for owner",
  finalized: "Finalized",
} as const;
