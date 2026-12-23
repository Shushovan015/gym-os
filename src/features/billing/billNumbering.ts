import type { PaymentMethod } from "./types";

export type BillNumberType = "cash" | "mobile_banking";

/**
 * Cash payments use the Cash bill-number sequence. Every other method
 * (Mobile Banking, bank transfer, digital wallet, card, other) uses the
 * Mobile Banking sequence. This mirrors
 * public.bill_number_type_for_payment_method in the database migration.
 */
export function billNumberTypeForPaymentMethod(
  method: PaymentMethod,
): BillNumberType {
  return method === "cash" ? "cash" : "mobile_banking";
}

export const billNumberTypeLabels: Record<BillNumberType, string> = {
  cash: "Cash",
  mobile_banking: "Mobile Banking",
};

export type PaymentReportRow = {
  id: number;
  invoiceId: number;
  billNumber: string | null;
  customerName: string | null;
  paymentMethod: PaymentMethod;
  billNumberType: BillNumberType;
  paymentDate: string;
  /** Signed amount in minor units: reversals are negative. */
  amountMinor: number;
  isReversal: boolean;
};

export type PaymentReportSummary = {
  /** Non-reversal transaction count. */
  count: number;
  /** Net collection in minor units (reversals subtracted). */
  totalMinor: number;
};

export type PaymentReport = {
  cash: PaymentReportSummary;
  mobileBanking: PaymentReportSummary;
  combined: PaymentReportSummary;
  rows: PaymentReportRow[];
};

type ReportPayment = {
  id: number;
  invoice_id: number;
  amount_minor: number;
  payment_method: PaymentMethod;
  payment_date: string;
  is_reversal: boolean;
};

type ReportInvoice = {
  id: number;
  invoice_number: string | null;
  customer_name: string;
};

/**
 * Build Cash / Mobile Banking / Combined payment report data from payment
 * rows joined to their invoices for bill numbers. Classification follows
 * the transaction's payment method, matching the numbering sequences.
 */
export function buildPaymentReport(
  payments: ReportPayment[],
  invoices: ReportInvoice[],
): PaymentReport {
  const invoiceById = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  const rows: PaymentReportRow[] = payments
    .map((payment) => {
      const invoice = invoiceById.get(payment.invoice_id);
      return {
        id: payment.id,
        invoiceId: payment.invoice_id,
        billNumber: invoice?.invoice_number ?? null,
        customerName: invoice?.customer_name ?? null,
        paymentMethod: payment.payment_method,
        billNumberType: billNumberTypeForPaymentMethod(payment.payment_method),
        paymentDate: payment.payment_date,
        amountMinor: payment.is_reversal
          ? -payment.amount_minor
          : payment.amount_minor,
        isReversal: payment.is_reversal,
      };
    })
    .sort(
      (a, b) =>
        a.paymentDate.localeCompare(b.paymentDate) || a.id - b.id,
    );

  const summarize = (selected: PaymentReportRow[]): PaymentReportSummary => ({
    count: selected.filter((row) => !row.isReversal).length,
    totalMinor: selected.reduce((total, row) => total + row.amountMinor, 0),
  });

  return {
    cash: summarize(rows.filter((row) => row.billNumberType === "cash")),
    mobileBanking: summarize(
      rows.filter((row) => row.billNumberType === "mobile_banking"),
    ),
    combined: summarize(rows),
    rows,
  };
}
