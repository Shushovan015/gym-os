import type { BillNumberType, PaymentMethod } from "./types";

export function billNumberTypeForMethod(method: PaymentMethod): BillNumberType {
  return method === "cash" ? "cash" : "mobile_banking";
}

export type PaymentReportRow = {
  amount_minor: number;
  payment_method: PaymentMethod;
  is_reversal?: boolean;
};

export function summarizePayments<T extends PaymentReportRow>(payments: T[]) {
  const summarize = (rows: T[]) => ({
    count: rows.filter((row) => !row.is_reversal).length,
    total: rows.reduce((sum, row) => sum + (row.is_reversal ? -row.amount_minor : row.amount_minor), 0),
  });
  const cash = payments.filter((row) => billNumberTypeForMethod(row.payment_method) === "cash");
  const mobileBanking = payments.filter((row) => billNumberTypeForMethod(row.payment_method) === "mobile_banking");
  return { cash: summarize(cash), mobileBanking: summarize(mobileBanking), combined: summarize(payments) };
}
