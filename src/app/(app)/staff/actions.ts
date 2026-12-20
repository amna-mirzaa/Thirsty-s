"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertOwner, AuthorizationError } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type ActionState = { ok?: string; error?: string };

const NewCashierSchema = z.object({
  displayName: z.string().trim().min(1, "Enter a name.").max(80),
  email: z.string().trim().toLowerCase().email("Enter a valid email."),
  password: z
    .string()
    .min(10, "Temporary password must be at least 10 characters.")
    .max(200),
  canSubmitClosing: z.boolean(),
});

/** Owner creates a cashier login. Cashiers cannot sign themselves up. */
export async function createCashier(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await assertOwner();
  } catch (err) {
    if (err instanceof AuthorizationError) return { error: err.message };
    throw err;
  }

  const parsed = NewCashierSchema.safeParse({
    displayName: formData.get("displayName"),
    email: formData.get("email"),
    password: formData.get("password"),
    canSubmitClosing: formData.get("canSubmitClosing") === "on",
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  }
  const input = parsed.data;

  const admin = createAdminClient();
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: input.email,
    password: input.password,
    email_confirm: true,
  });
  if (createError || !created.user) {
    return { error: "Could not create the login. The email may already be in use." };
  }

  const { error: profileError } = await admin.from("profiles").insert({
    id: created.user.id,
    display_name: input.displayName,
    role: "cashier",
    can_submit_closing: input.canSubmitClosing,
  });
  if (profileError) {
    // Undo the login so there is never a login without a profile.
    await admin.auth.admin.deleteUser(created.user.id);
    return { error: "Could not save the cashier profile. Nothing was created." };
  }

  revalidatePath("/staff");
  return { ok: `${input.displayName} can now sign in with ${input.email}.` };
}

const ToggleSchema = z.object({
  id: z.string().uuid(),
  field: z.enum(["is_active", "can_submit_closing"]),
  value: z.enum(["true", "false"]),
});

/** Owner turns a cashier's access or closing permission on or off. */
export async function setCashierFlag(formData: FormData): Promise<void> {
  const owner = await assertOwner();
  const parsed = ToggleSchema.parse({
    id: formData.get("id"),
    field: formData.get("field"),
    value: formData.get("value"),
  });
  if (parsed.id === owner.id) throw new AuthorizationError("The owner account cannot be changed here.");
  const value = parsed.value === "true";

  // Written as the owner, through row-level security. Deactivation takes
  // effect immediately: the database stops serving data to that account.
  const supabase = await createClient();
  const { error, count } = await supabase
    .from("profiles")
    .update({ [parsed.field]: value }, { count: "exact" })
    .eq("id", parsed.id)
    .eq("role", "cashier");
  if (error || count !== 1) throw new Error("Could not update the cashier.");

  if (parsed.field === "is_active") {
    // Also block or restore sign-in itself.
    const admin = createAdminClient();
    const { error: banError } = await admin.auth.admin.updateUserById(parsed.id, {
      ban_duration: value ? "none" : "876000h",
    });
    if (banError) {
      throw new Error(
        "Access was changed, but the sign-in block could not be updated. Try again.",
      );
    }
  }

  revalidatePath("/staff");
}
