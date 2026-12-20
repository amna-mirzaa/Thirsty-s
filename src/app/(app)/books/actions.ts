"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { assertOwner, AuthorizationError } from "@/lib/auth";
import { friendlyDbError } from "@/lib/db-errors";
import { createClient } from "@/lib/supabase/server";

export type FormState = { error?: string };

const code = z
  .string()
  .trim()
  .min(1, "Required.")
  .max(30)
  .regex(/^[0-9A-Za-z-]+$/, "Use only letters, numbers and dashes.");

const optionalCount = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : Number(v)))
  .refine((v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 1000), "Tickets per book must be 1 to 1000.");

async function ownerOrError(): Promise<FormState | null> {
  try {
    await assertOwner();
    return null;
  } catch (err) {
    if (err instanceof AuthorizationError) return { error: err.message };
    throw err;
  }
}

const AddSchema = z.object({
  requestId: z.string().uuid(),
  ticketTypeId: z.string().uuid("Choose a denomination."),
  gameNumber: code,
  bookNumber: code,
  ticketCount: optionalCount,
  activate: z.boolean(),
});

export async function addBookAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const denied = await ownerOrError();
  if (denied) return denied;

  const parsed = AddSchema.safeParse({
    requestId: formData.get("requestId"),
    ticketTypeId: formData.get("ticketTypeId"),
    gameNumber: formData.get("gameNumber"),
    bookNumber: formData.get("bookNumber"),
    ticketCount: formData.get("ticketCount") ?? "",
    activate: formData.get("activate") === "on",
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { error: `${issue?.path.join(" ") ?? "Form"}: ${issue?.message ?? "invalid"}` };
  }
  const input = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("add_book", {
    p_request_id: input.requestId,
    p_ticket_type_id: input.ticketTypeId,
    p_game_number: input.gameNumber,
    p_book_number: input.bookNumber,
    p_ticket_count: input.ticketCount,
    p_activate: input.activate,
  });
  if (error) return { error: friendlyDbError(error) };

  revalidatePath("/books");
  redirect(`/books/${(data as { book_id: string }).book_id}?done=added`);
}

const ActivateSchema = z.object({ requestId: z.string().uuid(), bookId: z.string().uuid() });

export async function activateBookAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const denied = await ownerOrError();
  if (denied) return denied;
  const parsed = ActivateSchema.safeParse({
    requestId: formData.get("requestId"),
    bookId: formData.get("bookId"),
  });
  if (!parsed.success) return { error: "Invalid request." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("activate_book", {
    p_request_id: parsed.data.requestId,
    p_book_id: parsed.data.bookId,
  });
  if (error) return { error: friendlyDbError(error) };

  revalidatePath("/books");
  redirect(`/books/${parsed.data.bookId}?done=activated`);
}

const EndSchema = z.object({
  requestId: z.string().uuid(),
  bookId: z.string().uuid(),
  outcome: z.enum(["sold_out", "replaced", "closed", "discarded", "returned"]),
  finalPosition: z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : Number(v)))
    .refine((v) => v === null || Number.isInteger(v), "Next ticket must be a whole number."),
  reason: z.string().trim().max(500),
});

export async function endBookAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const denied = await ownerOrError();
  if (denied) return denied;

  const parsed = EndSchema.safeParse({
    requestId: formData.get("requestId"),
    bookId: formData.get("bookId"),
    outcome: formData.get("outcome"),
    finalPosition: formData.get("finalPosition") ?? "",
    reason: formData.get("reason") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const input = parsed.data;
  const supabase = await createClient();

  if (input.outcome === "replaced") {
    const newBook = z
      .object({ ticketTypeId: z.string().uuid("Choose the new book's denomination."), gameNumber: code, bookNumber: code, ticketCount: optionalCount })
      .safeParse({
        ticketTypeId: formData.get("newTicketTypeId"),
        gameNumber: formData.get("newGameNumber"),
        bookNumber: formData.get("newBookNumber"),
        ticketCount: formData.get("newTicketCount") ?? "",
      });
    if (!newBook.success) {
      const issue = newBook.error.issues[0];
      return { error: `New book ${issue?.path.join(" ") ?? ""}: ${issue?.message ?? "invalid"}` };
    }
    const { data, error } = await supabase.rpc("replace_book", {
      p_request_id: input.requestId,
      p_book_id: input.bookId,
      p_final_position: input.finalPosition,
      p_reason: input.reason,
      p_new_ticket_type_id: newBook.data.ticketTypeId,
      p_new_game_number: newBook.data.gameNumber,
      p_new_book_number: newBook.data.bookNumber,
      p_new_ticket_count: newBook.data.ticketCount,
    });
    if (error) return { error: friendlyDbError(error) };
    revalidatePath("/books");
    redirect(`/books/${(data as { new_book_id: string }).new_book_id}?done=replacement`);
  }

  const { error } = await supabase.rpc("end_book", {
    p_request_id: input.requestId,
    p_book_id: input.bookId,
    p_outcome: input.outcome,
    p_final_position: input.finalPosition,
    p_reason: input.reason,
  });
  if (error) return { error: friendlyDbError(error) };
  revalidatePath("/books");
  redirect(`/books/${input.bookId}?done=ended`);
}
