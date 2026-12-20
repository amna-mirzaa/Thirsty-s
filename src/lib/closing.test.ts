import { describe, expect, it } from "vitest";
import { parseNext, previewLine } from "./closing";

const tenDollar = {
  previous_position: 13,
  max_next: 51,
  ticket_count: 50,
  price_cents: 1000,
  is_book_end: false,
  fixed_next: null,
};

describe("previewLine", () => {
  it("brief example: 13 -> 18 on a $10 book is 5 tickets and $50, not $180", () => {
    expect(previewLine(tenDollar, "18")).toEqual({ state: "ok", next: 18, sold: 5, salesCents: 5000, remaining: 33 });
  });
  it("no sales", () => {
    expect(previewLine(tenDollar, "13")).toMatchObject({ sold: 0, salesCents: 0 });
  });
  it("all sold is count + 1", () => {
    expect(previewLine(tenDollar, "51")).toMatchObject({ sold: 38, remaining: 0 });
  });
  it("rejects lower than previous, beyond count + 1, and non-numbers", () => {
    expect(previewLine(tenDollar, "12").state).toBe("error");
    expect(previewLine(tenDollar, "52").state).toBe("error");
    expect(previewLine(tenDollar, "1.5").state).toBe("error");
    expect(previewLine(tenDollar, "-3").state).toBe("error");
  });
  it("blank is not yet entered", () => {
    expect(previewLine(tenDollar, "  ")).toEqual({ state: "empty" });
  });
  it("an ended book uses its recorded final position", () => {
    expect(previewLine({ ...tenDollar, is_book_end: true, fixed_next: 20, max_next: 20 }, "")).toMatchObject({
      sold: 7,
      next: 20,
    });
  });
});

describe("parseNext", () => {
  it("parses whole numbers only", () => {
    expect(parseNext(" 7 ")).toBe(7);
    expect(parseNext("")).toBeNull();
    expect(parseNext("7a")).toBe("invalid");
  });
});
