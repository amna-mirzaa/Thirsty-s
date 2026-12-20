import "server-only";
import { createClient } from "@/lib/supabase/server";

export type BookStatus = "received" | "active" | "sold_out" | "replaced" | "closed" | "discarded" | "returned";

export type InventoryRow = {
  book_id: string;
  ticket_type_id: string;
  game_number: string;
  book_number: string;
  price_cents: number;
  ticket_count: number;
  status: BookStatus;
  official_position: number;
  current_position: number;
  tickets_remaining: number;
  official_tickets_sold: number;
  pending_tickets_sold: number;
  official_sales_cents: number | null;
  value_remaining_cents: number | null;
  last_closing_date: string | null;
  received_at: string;
  activated_business_date: string | null;
  ended_business_date: string | null;
  unused_tickets: number | null;
  end_reason: string | null;
  replaced_by_book_id: string | null;
};

export type TicketType = {
  id: string;
  price_cents: number;
  default_ticket_count: number;
  is_active: boolean;
};

export const STATUS_LABELS: Record<BookStatus, string> = {
  received: "In back",
  active: "On display",
  sold_out: "Sold out",
  replaced: "Replaced",
  closed: "Closed",
  discarded: "Discarded",
  returned: "Returned",
};

export async function getInventory(): Promise<InventoryRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("book_inventory");
  if (error) throw new Error("Could not load inventory");
  return ((data ?? []) as InventoryRow[]).map((r) => ({
    ...r,
    official_sales_cents: r.official_sales_cents === null ? null : Number(r.official_sales_cents),
    value_remaining_cents: r.value_remaining_cents === null ? null : Number(r.value_remaining_cents),
  }));
}

export async function getTicketTypes(): Promise<TicketType[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("ticket_types")
    .select("id, price_cents, default_ticket_count, is_active")
    .order("price_cents", { ascending: false });
  if (error) throw new Error("Could not load denominations");
  return data ?? [];
}

export function bookLabel(row: { game_number: string; book_number: string }): string {
  return `${row.game_number}-${row.book_number}`;
}
