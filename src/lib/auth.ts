import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export type AppRole = "owner" | "cashier";

export type Staff = {
  id: string;
  displayName: string;
  role: AppRole;
  canSubmitClosing: boolean;
};

/**
 * The signed-in staff member, verified on the server: the session is checked
 * with the Supabase Auth server and the profile is read through row-level
 * security. Returns null for no session, no profile, or a deactivated account.
 * Cached per request.
 */
export const getStaff = cache(async (): Promise<Staff | null> => {
  const supabase = await createClient();
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) return null;

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("id, display_name, role, is_active, can_submit_closing")
    .eq("id", userData.user.id)
    .maybeSingle();

  if (error || !profile || !profile.is_active) return null;

  return {
    id: profile.id,
    displayName: profile.display_name,
    role: profile.role,
    canSubmitClosing: profile.can_submit_closing,
  };
});

/** For pages: the signed-in staff member, or a redirect to sign-in. */
export async function requireStaff(): Promise<Staff> {
  const staff = await getStaff();
  if (!staff) redirect("/login?reason=signed-out");
  return staff;
}

/** For owner-only pages: redirects anyone else to the home screen. */
export async function requireOwnerPage(): Promise<Staff> {
  const staff = await requireStaff();
  if (staff.role !== "owner") redirect("/?denied=1");
  return staff;
}

export class AuthorizationError extends Error {
  constructor(message = "You do not have permission to do that.") {
    super(message);
    this.name = "AuthorizationError";
  }
}

/** For server actions: throws unless the caller is the active owner. */
export async function assertOwner(): Promise<Staff> {
  const staff = await getStaff();
  if (!staff || staff.role !== "owner") throw new AuthorizationError();
  return staff;
}
