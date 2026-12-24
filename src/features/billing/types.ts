export type InvoiceStatus = "draft" | "issued" | "cancelled";
export type BillingPaymentStatus = "unpaid" | "partially_paid" | "paid";
export type PaymentMethod = "cash" | "mobile_banking" | "card" | "bank_transfer" | "digital_wallet" | "other";
export type BillNumberType = "cash" | "mobile_banking";
export type InvoiceItemType = "membership" | "personal_training" | "product" | "miscellaneous";

export type InvoiceRow = {
  legacy_source?: string | null;
  php_product?: boolean; php_membership?: boolean;
  invoice_email_deliveries?: { status: string } | null;
  id: number; invoice_number: string | null; bill_number_type?: BillNumberType | null; member_ref: number | null; customer_name: string;
  customer_phone: string | null; customer_email: string | null; billing_date: string; due_date: string | null;
  invoice_status: InvoiceStatus; payment_status: BillingPaymentStatus; currency_code: string;
  subtotal_minor: number; discount_minor: number; tax_minor: number; total_minor: number;
  paid_minor: number; balance_minor: number; tax_enabled: boolean; tax_label: string;
  tax_rate_basis_points: number; notes: string | null; cancellation_reason: string | null;
  created_at: string;
};

export type InvoiceItemRow = {
  customer_type: import("./pricing").CustomerType | null;
  id: number; invoice_id: number; item_type: InvoiceItemType; product_id: number | null;
  variant_id: number | null; description: string; quantity: number; unit_price_minor: number;
  discount_minor: number; tax_minor: number; line_total_minor: number;
  unit_cost_minor?: number | null;
  membership_period_start: string | null; membership_period_end: string | null;
};

export type InvoicePaymentRow = {
  is_reversal?: boolean; reverses_payment_id?: number | null;
  id: number; invoice_id: number; amount_minor: number; payment_method: PaymentMethod;
  payment_date: string; reference: string | null; notes: string | null; created_at: string;
};

export type DraftLine = {
  customerType?: import("./pricing").CustomerType;
  key: string; itemType: InvoiceItemType; productId: number | null; variantId: number | null;
  description: string; quantity: number; unitPriceMinor: number; discountMinor: number;
  unitCostMinor?: number | null;
  membershipPeriodStart?: string; membershipPeriodEnd?: string;
};
