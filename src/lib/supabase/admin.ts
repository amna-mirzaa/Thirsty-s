import "server-only";
import { createClient } from "@supabase/supabase-js";
import { supabaseUrl } from "@/lib/env";

/**
 * Admin client using the Supabase secret (service role) key. It bypasses
 * row-level security, so it is used ONLY for managing logins (creating,
 * disabling) after the caller has been verified as the owner. Never import
 * this from a client component.
 */
export function createAdminClient() {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) {
    throw new Error("Missing environment variable SUPABASE_SECRET_KEY (server only).");
  }
  return createClient(supabaseUrl(), key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
