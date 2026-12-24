import { describe, expect, it } from "vitest";
import { billNumberTypeForMethod, summarizePayments } from "./billNumbering";

describe("bill numbering sequences", () => {
  it("maps cash to the cash sequence and every other method to mobile banking", () => {
    expect(billNumberTypeForMethod("cash")).toBe("cash");
    for (const method of ["mobile_banking", "card", "bank_transfer", "digital_wallet", "other"] as const) {
      expect(billNumberTypeForMethod(method)).toBe("mobile_banking");
    }
  });

  it("summarizes cash, mobile banking and combined reports with reversals", () => {
    const summary = summarizePayments([
      { amount_minor: 1000, payment_method: "cash" },
      { amount_minor: 500, payment_method: "cash", is_reversal: true },
      { amount_minor: 2000, payment_method: "mobile_banking" },
      { amount_minor: 300, payment_method: "digital_wallet" },
    ]);
    expect(summary.cash).toEqual({ count: 1, total: 500 });
    expect(summary.mobileBanking).toEqual({ count: 2, total: 2300 });
    expect(summary.combined).toEqual({ count: 3, total: 2800 });
  });
});
