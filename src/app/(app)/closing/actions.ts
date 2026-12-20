"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { AuthorizationError, requireStaff } from "@/lib/auth";
import { friendlyDbError } from "@/lib/db-errors";
import { can } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";

export type ClosingFormState = { error?: string };

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date.");

const SaveSchema = z.object({
  requestId: z.string().uuid(),
  businessDate: date,
  version: z
    .string()
    .transform((v) => (v === "" ? null : Number(v)))
    .refine((v) => v === null || Number.isInteger(v), "Invalid version."),
  periodStart: z
    .string()
    .transform((v) => (v === "" ? null : v))
    .refine((v) => v === null || /^\d{4}-\d{2}-\d{2}$/.test(v), "Invalid date."),
  intent: z.enum(["draft", "submit"]),
  lines: z
    .array(
      z.object({
        book_id: z.string().uuid(),
        // Kept as typed; the database checks it is a whole number in range.
        next_position: z.union([z.number().int(), z.null()]),
      }),
    )
    .max(500),
});

async function guard(action: "enter_closing" | "finalize_closing"): Promise<ClosingFormState | null> {
  const staff = await requireStaff();
  if (!can(staff, action)) {
    return { error: new AuthorizationError().message };
  }
  return null;
}

function parseLines(raw: FormDataEntryValue | null): unknown {
  try {
    return JSON.parse(String(raw ?? "[]"));
  } catch {
    return null;
  }
}

export async function saveClosingAction(_prev: ClosingFormState, formData: FormData): Promise<ClosingFormState> {
  const denied = await guard("enter_closing");
  if (denied) return denied;

  const parsed = SaveSchema.safeParse({
    requestId: formData.get("requestId"),
    businessDate: formData.get("businessDate"),
    version: formData.get("version") ?? "",
    periodStart: formData.get("periodStart") ?? "",
    intent: formData.get("intent"),
    lines: parseLines(formData.get("lines")),
  });
  if (!parsed.success) {
    return { error: "Every next-ticket number must be a whole number. Check the highlighted rows." };
  }
  const input = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.rpc("save_closing", {
    p_request_id: input.requestId,
    p_business_date: input.businessDate,
    p_expected_version: input.version,
    p_lines: input.lines,
    p_submit: input.intent === "submit",
    p_period_start: input.periodStart,
  });
  if (error) return { error: friendlyDbError(error) };

  revalidatePath("/closing");
  revalidatePath("/");
  redirect(`/closing?date=${input.businessDate}&done=${input.intent === "submit" ? "submitted" : "saved"}`);
}

const StepSchema = z.object({
  requestId: z.string().uuid(),
  closingId: z.string().uuid(),
  businessDate: date,
  version: z.coerce.number().int(),
});

async function ownerStep(
  fn: "finalize_closing" | "reopen_closing",
  done: string,
  formData: FormData,
): Promise<ClosingFormState> {
  const denied = await guard("finalize_closing");
  if (denied) return denied;
  const parsed = StepSchema.safeParse({
    requestId: formData.get("requestId"),
    closingId: formData.get("closingId"),
    businessDate: formData.get("businessDate"),
    version: formData.get("version"),
  });
  if (!parsed.success) return { error: "Invalid request. Reload the page." };

  const supabase = await createClient();
  const { error } = await supabase.rpc(fn, {
    p_request_id: parsed.data.requestId,
    p_closing_id: parsed.data.closingId,
    p_expected_version: parsed.data.version,
  });
  if (error) return { error: friendlyDbError(error) };

  revalidatePath("/closing");
  revalidatePath("/closings");
  revalidatePath("/books");
  revalidatePath("/");
  redirect(`/closing?date=${parsed.data.businessDate}&done=${done}`);
}

export async function finalizeClosingAction(_prev: ClosingFormState, formData: FormData) {
  return ownerStep("finalize_closing", "finalized", formData);
}

export async function reopenClosingAction(_prev: ClosingFormState, formData: FormData) {
  return ownerStep("reopen_closing", "reopened", formData);
}
