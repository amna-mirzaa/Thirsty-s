/**
 * Turns a database error into a message safe to show staff. Our own
 * functions raise plain-English messages with these codes; anything else
 * gets a generic message so internal details never reach the screen.
 */
const SAFE_CODES = new Set(["P0001", "P0002", "22023", "23505", "42501"]);

export function friendlyDbError(error: { code?: string; message?: string } | null | undefined): string {
  if (error?.code && SAFE_CODES.has(error.code) && error.message) {
    return error.message;
  }
  return "Something went wrong and nothing was saved. Please try again.";
}
