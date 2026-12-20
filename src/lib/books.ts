/**
 * Book position rules shared by the screens for instant feedback. The
 * database applies the same rules and is what actually decides; these
 * functions never produce a number that gets saved.
 *
 * A position is the NEXT ticket to sell: a new book is at 1 and a sold-out
 * book of N tickets is at N + 1.
 */

export type EndOutcome = "sold_out" | "replaced" | "closed" | "discarded" | "returned";

export const OUTCOME_LABELS: Record<EndOutcome, string> = {
  sold_out: "Sold out",
  replaced: "Replace with a new book",
  closed: "Close (stop selling)",
  discarded: "Discard",
  returned: "Return to lottery",
};

export type EndPreview =
  | { ok: true; finalPosition: number; ticketsSold: number; unusedTickets: number }
  | { ok: false; error: string };

export function soldOutPosition(ticketCount: number): number {
  return ticketCount + 1;
}

export function ticketsRemaining(currentPosition: number, ticketCount: number): number {
  return ticketCount + 1 - currentPosition;
}

/**
 * What ending an active book will record: tickets sold since the last
 * official closing and tickets left unused.
 */
export function previewEnd(args: {
  outcome: EndOutcome;
  officialPosition: number;
  ticketCount: number;
  finalPosition: number | null;
}): EndPreview {
  const { outcome, officialPosition, ticketCount } = args;
  const soldOut = soldOutPosition(ticketCount);
  const final = outcome === "sold_out" ? (args.finalPosition ?? soldOut) : args.finalPosition;

  if (final === null || !Number.isInteger(final)) {
    return { ok: false, error: "Enter the next ticket to sell." };
  }
  if (final < officialPosition) {
    return {
      ok: false,
      error: `Next ticket ${final} is lower than the last official closing position ${officialPosition}.`,
    };
  }
  if (final > soldOut) {
    return {
      ok: false,
      error: `Next ticket cannot be more than ${soldOut} for a ${ticketCount} ticket book (${soldOut} means sold out).`,
    };
  }
  if (outcome === "sold_out" && final !== soldOut) {
    return { ok: false, error: `A sold out ${ticketCount} ticket book must be at ${soldOut}.` };
  }
  if ((outcome === "closed" || outcome === "discarded" || outcome === "returned") && final === soldOut) {
    return { ok: false, error: "Every ticket is sold; choose Sold out or Replace instead." };
  }
  return {
    ok: true,
    finalPosition: final,
    ticketsSold: final - officialPosition,
    unusedTickets: soldOut - final,
  };
}

/** Parses a ticket position typed by a person. Returns null if not a whole number. */
export function parsePosition(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d{1,4}$/.test(trimmed)) return null;
  return Number.parseInt(trimmed, 10);
}
