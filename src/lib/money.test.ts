import { describe, expect, it } from "vitest";
import { formatCents, parseDollarsToCents, salesCents } from "./money";

describe("formatCents", () => {
  it("formats whole cents as US dollars", () => {
    expect(formatCents(5000)).toBe("$50.00");
    expect(formatCents(5)).toBe("$0.05");
    expect(formatCents(123456789)).toBe("$1,234,567.89");
    expect(formatCents(BigInt(1000))).toBe("$10.00");
  });

  it("refuses fractional cents", () => {
    expect(() => formatCents(10.5)).toThrow(RangeError);
  });
});

describe("parseDollarsToCents", () => {
  it.each([
    ["10", 1000],
    ["10.5", 1050],
    ["10.05", 1005],
    ["$1,250.00", 125000],
    ["0.1", 10],
    ["  3 ", 300],
  ])("parses %s", (input, cents) => {
    expect(parseDollarsToCents(input)).toBe(cents);
  });

  it.each(["", "abc", "1.234", "-5", "1e3", "10.", "$"])("rejects %s", (input) => {
    expect(parseDollarsToCents(input)).toBeNull();
  });

  it("avoids floating-point error (0.1 + 0.2 style)", () => {
    expect(parseDollarsToCents("0.29")).toBe(29);
    expect(parseDollarsToCents("1.15")).toBe(115);
  });
});

describe("salesCents", () => {
  it("multiplies tickets by price in cents (brief example: 5 x $10 = $50)", () => {
    expect(salesCents(5, 1000)).toBe(5000);
    expect(salesCents(0, 1000)).toBe(0);
  });

  it("refuses negative or fractional ticket counts", () => {
    expect(() => salesCents(-1, 1000)).toThrow(RangeError);
    expect(() => salesCents(1.5, 1000)).toThrow(RangeError);
  });
});
