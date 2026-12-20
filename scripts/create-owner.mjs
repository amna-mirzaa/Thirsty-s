#!/usr/bin/env node
/**
 * Creates the single owner account. Run once per environment:
 *
 *   node --env-file=.env.local scripts/create-owner.mjs "Owner Name" owner@example.com
 *
 * You are prompted for the password so it never lands in shell history.
 * Uses the Supabase secret key, so run it only from a trusted machine.
 */
import { createInterface } from "node:readline/promises";
import { stdin, stdout, argv, exit, env } from "node:process";
import { createClient } from "@supabase/supabase-js";

const [, , displayName, email] = argv;
if (!displayName || !email) {
  console.error('Usage: node --env-file=.env.local scripts/create-owner.mjs "Owner Name" owner@example.com');
  exit(1);
}

const url = env.NEXT_PUBLIC_SUPABASE_URL;
const secret = env.SUPABASE_SECRET_KEY;
if (!url || !secret) {
  console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must be set (see .env.example).");
  exit(1);
}

// Read the password without echoing it to the screen.
const rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY ?? false });
const prompt = "Owner password (min 12 characters): ";
stdout.write(prompt);
rl._writeToOutput = () => {};
const password = (await rl.question("")).trim();
rl.close();
stdout.write("\n");
if (password.length < 12) {
  console.error("Password must be at least 12 characters.");
  exit(1);
}

const admin = createClient(url, secret, { auth: { autoRefreshToken: false, persistSession: false } });

const { data: existing, error: existingError } = await admin
  .from("profiles")
  .select("id")
  .eq("role", "owner")
  .maybeSingle();
if (existingError) {
  console.error("Could not check for an existing owner:", existingError.message);
  exit(1);
}
if (existing) {
  console.error("An owner already exists. Only one owner is allowed.");
  exit(1);
}

const { data: created, error } = await admin.auth.admin.createUser({
  email: email.trim().toLowerCase(),
  password,
  email_confirm: true,
});
if (error || !created.user) {
  console.error("Could not create the login:", error?.message);
  exit(1);
}

const { error: profileError } = await admin.from("profiles").insert({
  id: created.user.id,
  display_name: displayName.trim(),
  role: "owner",
  can_submit_closing: true,
});
if (profileError) {
  await admin.auth.admin.deleteUser(created.user.id);
  console.error("Could not create the owner profile; the login was removed:", profileError.message);
  exit(1);
}

console.log(`Owner ${displayName} created. Sign in at /login with ${email}.`);
