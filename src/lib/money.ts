/**
 * Money is always handled as integer cents. These helpers only convert at the
 * edges (display and form input); no arithmetic is ever done on dollars.
 */

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
});

export function assertCents(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Expected a whole number of cents, got ${value}`);
  }
}

/** 5000 -> "$50.00" */
export function formatCents(cents: number | bigint): string {
  const n = typeof cents === "bigint" ? Number(cents) : cents;
  assertCents(n);
  // Integer cents / 100 is exact for display at these magnitudes.
  return usd.format(n / 100);
}

/**
 * Parses a dollar amount typed by a person ("10", "10.5", "$1,250.00") into
 * integer cents without floating-point arithmetic. Returns null if invalid.
 */
export function parseDollarsToCents(input: string): number | null {
  const cleaned = input.trim().replace(/^\$/, "").replace(/,/g, "");
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const dollars = Number.parseInt(match[1], 10);
  const fraction = (match[2] ?? "").padEnd(2, "0");
  const cents = dollars * 100 + Number.parseInt(fraction, 10);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Multiplies a ticket count by a price in cents, refusing unsafe results. */
export function salesCents(ticketsSold: number, priceCents: number): number {
  assertCents(priceCents);
  if (!Number.isSafeInteger(ticketsSold) || ticketsSold < 0) {
    throw new RangeError(`Invalid ticket count ${ticketsSold}`);
  }
  const result = ticketsSold * priceCents;
  assertCents(result);
  return result;
}
