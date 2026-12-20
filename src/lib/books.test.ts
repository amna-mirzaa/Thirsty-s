import { describe, expect, it } from "vitest";
import { parsePosition, previewEnd, ticketsRemaining } from "./books";

describe("ticketsRemaining", () => {
  it("counts from the next ticket to sell", () => {
    expect(ticketsRemaining(1, 50)).toBe(50);
    expect(ticketsRemaining(13, 50)).toBe(38);
    expect(ticketsRemaining(51, 50)).toBe(0);
  });
});

describe("previewEnd (mirrors the database rules)", () => {
  const base = { officialPosition: 13, ticketCount: 50 };

  it("sold out defaults to count + 1", () => {
    expect(previewEnd({ ...base, outcome: "sold_out", finalPosition: null })).toEqual({
      ok: true,
      finalPosition: 51,
      ticketsSold: 38,
      unusedTickets: 0,
    });
  });

  it("closing early records unused tickets separately from sales", () => {
    expect(previewEnd({ ...base, outcome: "closed", finalPosition: 31 })).toEqual({
      ok: true,
      finalPosition: 31,
      ticketsSold: 18,
      unusedTickets: 20,
    });
  });

  it("rejects positions below the official one or beyond count + 1", () => {
    expect(previewEnd({ ...base, outcome: "closed", finalPosition: 12 }).ok).toBe(false);
    expect(previewEnd({ ...base, outcome: "replaced", finalPosition: 52 }).ok).toBe(false);
    expect(previewEnd({ ...base, outcome: "closed", finalPosition: null }).ok).toBe(false);
  });

  it("requires Sold out or Replace when every ticket is sold", () => {
    expect(previewEnd({ ...base, outcome: "discarded", finalPosition: 51 }).ok).toBe(false);
    expect(previewEnd({ ...base, outcome: "replaced", finalPosition: 51 }).ok).toBe(true);
    expect(previewEnd({ ...base, outcome: "sold_out", finalPosition: 50 }).ok).toBe(false);
  });
});

describe("parsePosition", () => {
  it.each([
    ["13", 13],
    [" 51 ", 51],
  ])("parses %s", (input, value) => expect(parsePosition(input)).toBe(value));
  it.each(["", "1.5", "-1", "abc", "12345"])("rejects %s", (input) =>
    expect(parsePosition(input)).toBeNull(),
  );
});
