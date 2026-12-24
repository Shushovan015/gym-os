export type MembershipType = string;
export type MembershipStatus = "active" | "paused" | "cancelled" | "expired";
export type PaymentStatus = "paid" | "unpaid" | "overdue";
export type MembershipFeeStatus = "paid" | "unpaid" | "overdue" | "partial";
export type AttendanceStatus = "present" | "late" | "absent" | "excused";
export type DateDisplayPreference = "bs" | "ad" | "both";

export type MemberRow = {
  id: number;
  member_id: string;
  key_no?: number | null;
  full_name: string;
  email: string | null;
  phone: string;
  address?: string | null;
  photo_url?: string | null;
  membership_type: MembershipType;
  membership_status: MembershipStatus;
  start_date: string | null;
  end_date: string | null;
  last_visit_date: string | null;
  payment_status: PaymentStatus;
  payment_due_date: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  is_active: boolean;
  activated_at: string | null;
  deactivated_at: string | null;
  membership_fee_summary?: MembershipFeeSummary;
};

export type MembershipFee = {
  billing_period_bs?: string | null;
  id: number;
  member_id: number;
  billing_month: string;
  amount_minor: number;
  currency_code: string;
  status: MembershipFeeStatus;
  paid_amount_minor: number;
  due_date: string;
  paid_at: string | null;
  paid_by: string | null;
  invoice_id: number | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type MembershipFeeSummary = {
  total_due: number;
  total_paid: number;
  overdue_count: number;
  unpaid_count: number;
  partial_count: number;
  paid_count: number;
  next_due_date: string | null;
  next_due_amount: number | null;
  next_due_month: string | null;
  currency_code: string;
};

export type MemberMembershipFeeStatus = {
  has_outstanding: boolean;
  outstanding_fees: MembershipFee[] | null;
  paid_fees: MembershipFee[] | null;
  summary: MembershipFeeSummary;
};

export type MemberForm = Omit<MemberRow, "id" | "created_at" | "updated_at" | "deleted_at" | "membership_fee_summary" | "is_active" | "activated_at" | "deactivated_at" | "key_no">;

export type MemberStatusHistoryRow = {
  id: number;
  member_id: number;
  status: "active" | "inactive";
  changed_by: string | null;
  changed_at: string;
  notes: string | null;
};

export type MeasurementRow = {
  id: number;
  member_ref: number;
  recorded_at: string;
  weight_kg: number | null;
  body_fat_percent: number | null;
  chest_cm: number | null;
  waist_cm: number | null;
  hips_cm: number | null;
  arm_cm: number | null;
  thigh_cm: number | null;
  notes: string | null;
  created_at: string;
};

export type TransformationRow = {
  id: number;
  member_ref: number;
  captured_at: string;
  milestone_title: string | null;
  milestone_notes: string | null;
  photo_url: string | null;
  created_at: string;
};

export type MemberReportLogRow = {
  id: number;
  member_ref: number;
  recipient_email: string | null;
  status: "sent" | "failed";
  error_message: string | null;
  sent_by: string | null;
  sent_at: string;
  created_at: string;
};

export type GeneratedReportMilestone = {
  captured_at: string;
  milestone_title: string;
  milestone_notes: string | null;
  photo_url: string | null;
};

export type GeneratedProgressReport = {
  gym_name: string;
  member_id: string;
  member_name: string;
  generated_at: string;
  summary_lines: string[];
  recent_milestones: GeneratedReportMilestone[];
};

export type SendProgressReportResponse = {
  ok: boolean;
  error?: string;
  report?: GeneratedProgressReport;
};

export type SetMemberActiveStatusParams = {
  p_member_id: number;
  p_is_active: boolean;
  p_changed_by?: string;
  p_notes?: string;
};

export type SetMemberActiveStatusResponse = {
  ok: boolean;
  error?: string;
};

export type AttendanceRow = {
  id: number;
  member_ref: number;
  attendance_date: string;
  status: AttendanceStatus;
  deleted_at: string | null;
};

export type HolidayRow = {
  id: number;
  holiday_date: string;
  name: string | null;
};

export type HolidayTemplateRow = {
  id: number;
  name: string;
  bs_month: number;
  bs_day: number;
  is_active: boolean;
};

export type AdminSettings = {
  id: number;
  gym_name: string;
  logo_url: string | null;
  phone: string;
  email: string;
  address: string;
  operating_hours: string;
  weekly_closing_day: number;
  expiry_warning_days: number;
  absent_after_days: number;
  default_membership_type: MembershipType;
  date_display_preference: DateDisplayPreference;
  attendance_holiday_lock: boolean;
invoice_prefix: string;
  invoice_start_number: number;
  cash_bill_number: number;
  mobile_banking_bill_number: number;
  bill_sender_email: string | null;
  currency_code: string;
  currency_minor_unit: number;
  tax_enabled: boolean;
  tax_label: string;
  tax_rate_basis_points: number;
  pan_vat_number: string | null;
  receipt_footer: string;
  allow_negative_stock: boolean;
  created_at?: string;
  updated_at?: string;
};

export type SelectOption<T extends string | number = string> = {
  label: string;
  value: T;
};

export const membershipTypes: MembershipType[] = ["monthly", "quarterly", "yearly", "trial"];
export const membershipStatuses: MembershipStatus[] = ["active", "paused", "cancelled", "expired"];
export const paymentStatuses: PaymentStatus[] = ["paid", "unpaid", "overdue"];
export const membershipFeeStatuses: MembershipFeeStatus[] = ["paid", "unpaid", "overdue", "partial"];
export const attendanceStatuses: AttendanceStatus[] = ["present", "late", "absent", "excused"];
