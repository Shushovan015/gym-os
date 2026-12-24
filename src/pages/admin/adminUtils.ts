import NepaliDate from "nepali-date-converter";
import type {
  AdminSettings,
  MemberForm,
  MemberRow,
  MembershipFeeStatus,
  MembershipStatus,
  MembershipType,
  PaymentStatus,
} from "./adminTypes";
import { membershipFeeStatuses, membershipStatuses, membershipTypes, paymentStatuses } from "./adminTypes";

export const BS_MONTHS = [
  "Baisakh",
  "Jestha",
  "Asar",
  "Shrawan",
  "Bhadra",
  "Ashoj",
  "Kartik",
  "Mangsir",
  "Poush",
  "Magh",
  "Falgun",
  "Chaitra",
];

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const defaultAdminSettings: AdminSettings = {
  id: 1,
  gym_name: "A&A Health Club",
  logo_url: null,
  phone: "+977 98XXXXXXXX",
  email: "info@aahealthclub.com",
  address: "Butwal, Rupandehi, Nepal",
  operating_hours: "Daily, 5:00 AM - 9:00 PM",
  weekly_closing_day: 6,
  expiry_warning_days: 7,
  absent_after_days: 8,
  default_membership_type: "monthly",
  date_display_preference: "bs",
  attendance_holiday_lock: true,
invoice_prefix: "GYM",
  invoice_start_number: 1,
  cash_bill_number: 1,
  mobile_banking_bill_number: 1,
  bill_sender_email: null,
  currency_code: "NPR",
  currency_minor_unit: 2,
  tax_enabled: false,
  tax_label: "Tax",
  tax_rate_basis_points: 0,
  pan_vat_number: null,
  receipt_footer: "Thank you for choosing us.",
  allow_negative_stock: false,
};

export const emptyMemberForm: MemberForm = {
  member_id: "",
  full_name: "",
  email: "",
  phone: "",
  address: "",
  photo_url: "",
  membership_type: "monthly",
  membership_status: "active",
  start_date: "",
  end_date: "",
  last_visit_date: "",
  payment_status: "unpaid",
  payment_due_date: "",
  notes: "",
};

export function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

export function friendlyAdminError(message: string, context?: string) {
  const text = message.toLowerCase();
  if (text.includes("insufficient stock")) return context ? `There is not enough ${context} available. Reduce the quantity or add more stock.` : "There is not enough stock available. Reduce the quantity or add more stock.";
  if (text.includes("duplicate") || text.includes("unique constraint")) return "This information is already in use. Check the product code, barcode, member ID or bill number.";
  if (text.includes("payment exceeds") || text.includes("outside invoice balance")) return "The payment cannot be more than the remaining bill balance.";
  if (text.includes("variant is unavailable")) return "This product option is no longer available. Choose another product.";
  if (text.includes("row-level security") || text.includes("admin access required")) return "Your admin session does not have permission for this action. Sign in again and retry.";
  return message;
}

export function pad2(value: number) {
  return value.toString().padStart(2, "0");
}

export function formatAdDate(date: Date) {
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function getNepalTodayAdDate() {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kathmandu",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function parseAdDate(adDate: string | null | undefined) {
  if (!adDate || !/^\d{4}-\d{2}-\d{2}$/.test(adDate)) return null;
  const date = new Date(`${adDate}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && formatAdDate(date) === adDate ? date : null;
}

export function addDays(adDate: string, days: number) {
  const date = parseAdDate(adDate);
  if (!date) return adDate;
  date.setUTCDate(date.getUTCDate() + days);
  return formatAdDate(date);
}

export function diffInDays(fromAdDate: string, toAdDate: string) {
  const from = parseAdDate(fromAdDate);
  const to = parseAdDate(toAdDate);
  if (!from || !to) return null;
  return Math.ceil((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24));
}

export function isValidAdDate(value: string | null | undefined) {
  if (!value) return true;
  return parseAdDate(value) !== null;
}

export function formatDateTime(value: string | null | undefined) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${formatDisplayDate(value.slice(0, 10))} · ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

function nepaliDateFromAd(adDate: string | null | undefined) {
  // The converter can return a plausible but incorrect BS date for pre-epoch AD values.
  if (!adDate || adDate < "1943-04-14" || adDate > "2034-04-13") return null;
  const date = parseAdDate(adDate);
  if (!date) return null;
  try {
    return new NepaliDate(date);
  } catch {
    return null;
  }
}

export function formatBsDateFromAd(adDate: string | null | undefined) {
  return adToBsString(adDate) || adDate || "-";
}

export function adToBsString(adDate: string | null | undefined) {
  return nepaliDateFromAd(adDate)?.format("YYYY-MM-DD") ?? "";
}

export function bsStringToAdDate(bsDate: string) {
  const value = bsDate.trim();
  if (!value) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  try {
    const bs = new NepaliDate(value);
    if (bs.format("YYYY-MM-DD") !== value) return null;
    // Convert to AD using toJsDate(), then extract LOCAL components
    // toJsDate() returns a date at 22:00 UTC (04:00 Nepal next day), so local components are correct
    const jsDate = bs.toJsDate();
    const utcDate = new Date(Date.UTC(jsDate.getFullYear(), jsDate.getMonth(), jsDate.getDate()));
    return formatAdDate(utcDate);
  } catch {
    return null;
  }
}

export function formatDisplayDate(adDate: string | null | undefined) {
  if (!adDate) return "-";
  const bs = adToBsString(adDate);
  return bs ? `${bs} BS` : isValidAdDate(adDate) ? `${adDate} AD` : adDate;
}

export function normalizeNullable(value: string | null | undefined) {
  const cleaned = String(value ?? "").trim();
  return cleaned.length ? cleaned : null;
}

export function normalizePhone(value: string) {
  return value.replace(/[^\d+\s-]/g, "").replace(/\s+/g, " ").trim();
}

export function isValidEmail(value: string | null | undefined) {
  if (!value) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function getMemberLifecycle(member: Pick<MemberRow, "membership_status" | "end_date" | "deleted_at">, todayAd = getNepalTodayAdDate()) {
  if (member.deleted_at) return "deleted";
  if (member.membership_status === "paused") return "paused";
  if (member.membership_status === "cancelled") return "cancelled";
  const daysLeft = member.end_date ? diffInDays(todayAd, member.end_date) : null;
  if (daysLeft !== null && daysLeft < 0) return "expired";
  if (member.membership_status === "expired") return "expired";
  if (daysLeft !== null && daysLeft <= 7) return "expiring";
  return "active";
}

export function changedMemberIdentity(form: MemberForm, original: MemberRow | null) {
  return {
    member_id: !original || form.member_id.trim() !== original.member_id.trim(),
    phone: !original || normalizePhone(form.phone) !== normalizePhone(original.phone),
    email: !original || (form.email ?? "").trim() !== (original.email ?? "").trim(),
  };
}

export function validateMemberForm(form: MemberForm, existing: MemberRow[], original: MemberRow | null) {
  const errors: Partial<Record<keyof MemberForm, string>> = {};
  const memberId = form.member_id.trim();
  const changed = changedMemberIdentity(form, original);
  const editingId = original?.id;

  if (!memberId) errors.member_id = "Member ID is required.";
  if (!form.full_name.trim() || form.full_name.trim().length < 2) {
    errors.full_name = "Full name must be at least 2 characters.";
  }
  if (changed.phone && !form.phone.trim()) errors.phone = "Phone number is required.";
  if (changed.email && !isValidEmail(form.email)) errors.email = "Enter a valid email address.";
  if (!form.membership_type.trim()) errors.membership_type = "Select a plan.";
  if (!membershipStatuses.includes(form.membership_status)) errors.membership_status = "Select a valid status.";
  if (!paymentStatuses.includes(form.payment_status)) errors.payment_status = "Select a valid payment status.";

  if (!isValidAdDate(form.start_date)) errors.start_date = "Choose a valid Nepali date.";
  if (!isValidAdDate(form.end_date)) errors.end_date = "Choose a valid Nepali date.";
  if (!isValidAdDate(form.last_visit_date)) errors.last_visit_date = "Choose a valid Nepali date.";
  if (!isValidAdDate(form.payment_due_date)) errors.payment_due_date = "Choose a valid Nepali date.";

  const duplicate = existing.find((member) => member.member_id.trim() === memberId && member.id !== editingId);
  if (changed.member_id && duplicate) errors.member_id = "Another member already uses this ID.";
  const normalizedPhone = normalizePhone(form.phone);
  const duplicatePhone = existing.find((member) => normalizePhone(member.phone) === normalizedPhone && member.id !== editingId);
  if (changed.phone && normalizedPhone && duplicatePhone) errors.phone = `This phone belongs to ${duplicatePhone.full_name}${duplicatePhone.deleted_at ? " in Deleted members" : ""}. Open that existing record instead.`;
  const normalizedEmail = form.email?.trim().toLowerCase() ?? "";
  const duplicateEmail = normalizedEmail && existing.find((member) => member.email?.trim().toLowerCase() === normalizedEmail && member.id !== editingId);
  if (changed.email && duplicateEmail) errors.email = `This email belongs to ${duplicateEmail.full_name}${duplicateEmail.deleted_at ? " in Deleted members" : ""}. Open that existing record instead.`;

  return errors;
}

export function hasValidationErrors(errors: Partial<Record<keyof MemberForm, string>>) {
  return Object.values(errors).some(Boolean);
}

export function toMemberPayload(form: MemberForm) {
  return {
    member_id: form.member_id.trim(),
    full_name: form.full_name.trim(),
    email: normalizeNullable(form.email),
    phone: normalizePhone(form.phone),
    address: normalizeNullable(form.address),
    photo_url: normalizeNullable(form.photo_url),
    membership_type: form.membership_type,
    membership_status: form.membership_status,
    start_date: normalizeNullable(form.start_date),
    end_date: normalizeNullable(form.end_date),
    last_visit_date: normalizeNullable(form.last_visit_date),
    payment_status: form.payment_status,
    payment_due_date: normalizeNullable(form.payment_due_date),
    notes: normalizeNullable(form.notes),
  };
}

export function statusLabel(value: string) {
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export const MIN_BS_YEAR = 2000;
export const MAX_BS_YEAR = 2090;

export function buildBsMonthDays(bsYear: number, bsMonthIndex: number, closingDay: number) {
  const result: Array<{
    bsDay: number;
    adDate: string;
    weekday: string;
    weekdayIndex: number;
    isClosingDay: boolean;
  }> = [];

  if (!Number.isInteger(bsYear) || bsYear < MIN_BS_YEAR || bsYear > MAX_BS_YEAR
      || !Number.isInteger(bsMonthIndex) || bsMonthIndex < 0 || bsMonthIndex > 11) return result;

  for (let day = 1; day <= 32; day += 1) {
    let bsDate: NepaliDate;
    try {
      bsDate = new NepaliDate(bsYear, bsMonthIndex, day);
    } catch {
      // Probing the end of the final supported month can cross the converter's range.
      break;
    }
    if (bsDate.getYear() !== bsYear || bsDate.getMonth() !== bsMonthIndex) break;
    const weekdayIndex = bsDate.getDay();
    // Convert BS date to AD using toJsDate(), then extract LOCAL components
    // toJsDate() returns a date at 22:00 UTC (04:00 Nepal next day), so local components are correct
    const jsDate = bsDate.toJsDate();
    const utcDate = new Date(Date.UTC(jsDate.getFullYear(), jsDate.getMonth(), jsDate.getDate()));
    result.push({
      bsDay: day,
      adDate: formatAdDate(utcDate),
      weekday: WEEKDAYS[weekdayIndex] ?? "Day",
      weekdayIndex,
      isClosingDay: weekdayIndex === closingDay,
    });
  }

  return result;
}

export function toNullableNumber(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isMembershipStatus(value: string): value is MembershipStatus {
  return membershipStatuses.includes(value as MembershipStatus);
}

export function isPaymentStatus(value: string): value is PaymentStatus {
  return paymentStatuses.includes(value as PaymentStatus);
}

export function isMembershipType(value: string): value is MembershipType {
  return membershipTypes.includes(value as MembershipType);
}

export function isMembershipFeeStatus(value: string): value is MembershipFeeStatus {
  return membershipFeeStatuses.includes(value as MembershipFeeStatus);
}

export function membershipFeeStatusTone(status: MembershipFeeStatus): "success" | "warning" | "danger" | "neutral" {
  if (status === "paid") return "success";
  if (status === "overdue") return "danger";
  if (status === "partial") return "warning";
  return "warning"; // unpaid
}

export function formatMembershipFeeAmount(minor: number, currencyCode: string = "NPR"): string {
  const major = (minor / 100).toFixed(2);
  return `${major} ${currencyCode}`;
}

export function isPayableFee(fee: { amount_minor: number; paid_amount_minor: number }) {
  return fee.amount_minor > fee.paid_amount_minor;
}

export function isZeroAmountFee(fee: { amount_minor: number }) {
  return fee.amount_minor === 0;
}

export function getMonthNameFromBillingMonth(billingMonth: string): string {
  return getMonthNameFromDueDate(billingMonth);
}

export function getMonthNameFromDueDate(dueDate: string): string {
  // due_date is stored as AD date (e.g., '2026-08-24') but represents a Nepali calendar date
  // Convert to BS to get the correct Nepali month name
  if (!dueDate) return "";
  const bs = nepaliDateFromAd(dueDate);
  return bs ? `${BS_MONTHS[bs.getMonth()]} ${bs.getYear()}` : formatDisplayDate(dueDate);
}

export function formatBillingPeriod(billingMonth: string): string {
  // Returns "September 2026 Membership Fee"
  return `${getMonthNameFromBillingMonth(billingMonth)} Membership Fee`;
}

export function formatBillingPeriodFromDueDate(dueDate: string): string {
  // Returns "Bhadra 2083 Membership Fee" using the due_date's Nepali month
  return `${getMonthNameFromDueDate(dueDate)} Membership Fee`;
}

export function addMonthsPreservingDay(adDate: string, months: number): string {
  // Parse as local date to avoid timezone issues
  const [year, month, day] = adDate.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  
  const targetDay = date.getDate();
  date.setMonth(date.getMonth() + months);
  
  // Handle month-end dates (e.g., Jan 31 -> Feb 28/29)
  if (date.getDate() !== targetDay) {
    // Day rolled over, go to last day of previous month
    date.setDate(0);
  }
  
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getNextMonthFirstDay(adDate: string): string {
  // Get first day of current month, then add 1 month
  const [year, month] = adDate.split("-").map(Number);
  const date = new Date(year, month - 1, 1);
  date.setMonth(date.getMonth() + 1);
  
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}-01`;
}
