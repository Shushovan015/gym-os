import { describe, expect, it } from "vitest";
import {
  billNumberTypeForPaymentMethod,
  buildPaymentReport,
} from "./billNumbering";
import type { PaymentMethod } from "./types";

describe("bill number sequence selection", () => {
  it.each([
    ["cash", "cash"],
    ["mobile_banking", "mobile_banking"],
    ["bank_transfer", "mobile_banking"],
    ["digital_wallet", "mobile_banking"],
    ["card", "mobile_banking"],
    ["other", "mobile_banking"],
  ] as Array<[PaymentMethod, string]>)(
    "maps %s to the %s sequence",
    (method, expected) => {
      expect(billNumberTypeForPaymentMethod(method)).toBe(expected);
    },
  );
});

describe("payment report", () => {
  const invoices = [
    { id: 1, invoice_number: "1001", customer_name: "Cash One" },
    { id: 2, invoice_number: "1002", customer_name: "Cash Two" },
    { id: 3, invoice_number: "5001", customer_name: "Mobile One" },
    { id: 4, invoice_number: "5002", customer_name: "Mobile Two" },
  ];
  const payments = [
    { id: 1, invoice_id: 1, amount_minor: 10000, payment_method: "cash" as const, payment_date: "2026-12-01", is_reversal: false },
    { id: 2, invoice_id: 3, amount_minor: 20000, payment_method: "mobile_banking" as const, payment_date: "2026-12-01", is_reversal: false },
    { id: 3, invoice_id: 2, amount_minor: 15000, payment_method: "cash" as const, payment_date: "2026-12-02", is_reversal: false },
    { id: 4, invoice_id: 4, amount_minor: 5000, payment_method: "bank_transfer" as const, payment_date: "2026-12-02", is_reversal: false },
    { id: 5, invoice_id: 4, amount_minor: 5000, payment_method: "bank_transfer" as const, payment_date: "2026-12-03", is_reversal: true },
  ];

  it("separates cash and mobile banking counts, totals and bill numbers", () => {
    const report = buildPaymentReport(payments, invoices);
    expect(report.cash).toEqual({ count: 2, totalMinor: 25000 });
    expect(report.mobileBanking).toEqual({ count: 2, totalMinor: 20000 });
    expect(report.combined).toEqual({ count: 4, totalMinor: 45000 });
    expect(report.rows.map((row) => row.billNumber)).toEqual([
      "1001",
      "5001",
      "1002",
      "5002",
      "5002",
    ]);
    expect(report.rows.at(-1)?.amountMinor).toBe(-5000);
  });

  it("handles payments whose invoice is outside the fetched set", () => {
    const report = buildPaymentReport(
      [{ id: 9, invoice_id: 99, amount_minor: 700, payment_method: "cash", payment_date: "2026-12-04", is_reversal: false }],
      [],
    );
    expect(report.rows[0].billNumber).toBeNull();
    expect(report.cash).toEqual({ count: 1, totalMinor: 700 });
  });
});
