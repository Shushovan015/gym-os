import { namePrefixPattern, normalizeNameSearch } from "@src/utils/nameSearch";
import { useNextBillNumber } from "@src/features/billing/useNextBillNumber";
import { customerTypeLabels, inventoryPrice, type CustomerType } from "@src/features/billing/pricing";
import { useBillEmail } from "@src/features/billing/useBillEmail";
import { useDebouncedValue } from "@src/hooks/useDebouncedValue";
import { useLatestRequest } from "@src/hooks/useLatestRequest";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Banknote,
  ListFilter,
  FilePlus2,
  Printer,
  ReceiptText,
  RotateCcw,
  Search,
  WalletCards,
} from "lucide-react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@src/Client/supabase";
import { PhpApiError, phpGet, phpPost, usePhpApi } from "@src/Client/phpApi";
import {
  AdminBadge,
  AdminBsDateInput,
  AdminButton,
  AdminCard,
  AdminDialog,
  AdminDrawer,
  AdminEmptyState,
  AdminField,
  AdminInput,
  AdminLoading,
  AdminMetricCard,
  AdminNotice,
  AdminPageHeader,
  AdminSelect,
  AdminTableScroll,
  AdminTableShell,
  AdminTextarea,
} from "@src/components/admin/AdminUI";
import type { MemberRow, AdminSettings, MembershipFee } from "./adminTypes";
import {
  defaultAdminSettings,
  friendlyAdminError,
  formatDisplayDate,
  getNepalTodayAdDate,
  formatBillingPeriodFromDueDate,
  formatMembershipFeeAmount,
  isPayableFee,
  isZeroAmountFee,
} from "./adminUtils";
import type {
  InventoryProduct,
  InventoryVariant,
} from "@src/features/inventory/types";
import type {
  DraftLine,
  InvoiceItemRow,
  InvoicePaymentRow,
  InvoiceRow,
  PaymentMethod,
} from "@src/features/billing/types";
import { calculateInvoiceTotals, calculateLineSubtotal } from "@src/features/billing/calculations";
import {
  formatMoney,
  majorToMinor,
  minorToInput,
} from "@src/features/billing/currency";

type BillingSettings = AdminSettings & {
  invoice_prefix: string;
  currency_code: string;
  currency_minor_unit: number;
  tax_enabled: boolean;
  tax_label: string;
  tax_rate_basis_points: number;
  pan_vat_number: string | null;
  receipt_footer: string;
};
type LocationState = { memberId?: number; feeId?: number };
type BillablePlan = { id: number; title: string; price: string; is_active: boolean };
type PhpReceipt = { invoice: InvoiceRow; items: InvoiceItemRow[]; payments: InvoicePaymentRow[] };
type BillingAttempt = { key: string; path: string; payload: object };
type AttemptResult = { invoice_id: number; invoice_number?: string; invoice_status?: string };
type RecoveredAttempt = { key: string; path: string; status: "pending" | "committed"; result: AttemptResult | null };
const paymentMethods: Array<{ value: PaymentMethod; label: string }> = [
  { value: "cash", label: "Cash" },
  { value: "mobile_banking", label: "Mobile Banking" },
  { value: "card", label: "Card" },
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "digital_wallet", label: "Digital wallet" },
  { value: "other", label: "Other" },
];
const makeKey = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const statusTone = (status: string) =>
  status === "paid"
    ? ("success" as const)
    : status === "partially_paid"
      ? ("warning" as const)
      : status === "cancelled"
        ? ("danger" as const)
        : ("neutral" as const);
const displayPriceToInput = (value: string) => {
  const normalized = value
    .replace(/[,_\s]/g, "")
    .match(/[0-9]+(?:\.[0-9]+)?/)?.[0];
  return normalized && Number(normalized) >= 0 ? normalized : "";
};

export default function AdminBilling() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const today = getNepalTodayAdDate();
  const [settings, setSettings] = useState<BillingSettings>({
    ...defaultAdminSettings,
    invoice_prefix: "GYM",
    currency_code: "NPR",
    currency_minor_unit: 2,
    tax_enabled: false,
    tax_label: "Tax",
    tax_rate_basis_points: 0,
    pan_vat_number: null,
    receipt_footer: "Thank you for choosing us.",
  });
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [invoiceCount, setInvoiceCount] = useState(0);
  const [billingSummary, setBillingSummary] = useState({ revenue_today: 0, revenue_month: 0, invoices_today: 0, unpaid: 0, partially_paid: 0, outstanding: 0 });
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [products, setProducts] = useState<InventoryProduct[]>([]);
  const [variants, setVariants] = useState<InventoryVariant[]>([]);
  const [membershipPlans, setMembershipPlans] = useState<BillablePlan[]>([]);
  const [trainingPlans, setTrainingPlans] = useState<BillablePlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [paymentFilter, setPaymentFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState("");
  const [pendingAttempt, setPendingAttempt] = useState<BillingAttempt | null>(null);
  const [balanceAttempt, setBalanceAttempt] = useState<BillingAttempt | null>(null);
  const [balanceError, setBalanceError] = useState("");
  const [recoveredAttempt, setRecoveredAttempt] = useState<RecoveredAttempt | null>(null);
  const [recoveryReady, setRecoveryReady] = useState(!usePhpApi);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const paymentInFlight = useRef(false);
  const receiptRequest = useRef(0);
  useEffect(() => {
    if (!usePhpApi) return;
    let active = true;
    phpGet<{ attempt: RecoveredAttempt | null }>("/billing/attempt").then(({ attempt }) => {
      if (active) {
        setRecoveredAttempt(attempt);
        setRecoveryReady(true);
      }
    }).catch(() => {
      if (active) setRecoveryError("Could not check for a pending payment. Reload Billing before entering a payment.");
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const result = recoveredAttempt?.result;
    if (!result) return;
    void readPhpReceipt(result.invoice_id).catch(() => setRecoveryError("Could not load the recovered receipt. You can open it again."));
    // The saved result is the only trigger for opening a recovered receipt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recoveredAttempt]);
  useEffect(() => {
    if (!pendingAttempt && !balanceAttempt) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pendingAttempt, balanceAttempt]);
  const [productCustomerType, setProductCustomerType] = useState<CustomerType>("general");
  const [memberId, setMemberId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [dueDate, setDueDate] = useState(today);
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [discount, setDiscount] = useState("0");
  const [paymentAmount, setPaymentAmount] = useState("0");
  const [paymentTouched, setPaymentTouched] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const billNumber = useNextBillNumber(createOpen, paymentMethod);
  const submittingFee = useRef(false);
  const [saving, setSaving] = useState(false);
  const [lineType, setLineType] = useState<DraftLine["itemType"] | "membership_fee_collection">("membership_fee_collection");
  const [lineDescription, setLineDescription] = useState("");
  const [linePrice, setLinePrice] = useState("");
  const [lineVariant, setLineVariant] = useState("");
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [detail, setDetail] = useState<InvoiceRow | null>(null);
  const [detailItems, setDetailItems] = useState<InvoiceItemRow[]>([]);
  const [detailPayments, setDetailPayments] = useState<InvoicePaymentRow[]>([]);
  const [detailFeeBalance, setDetailFeeBalance] = useState<number | null>(null);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [newPayment, setNewPayment] = useState("");
  const [newPaymentMethod, setNewPaymentMethod] =
    useState<PaymentMethod>("cash");
  const [customerMode, setCustomerMode] = useState<"member" | "walkin">(
    "member",
  );
  const [productSearch, setProductSearch] = useState("");
  const [memberSearch, setMemberSearch] = useState("");
  const debouncedMemberSearch = useDebouncedValue(memberSearch);
  const beginMemberSearch = useLatestRequest(JSON.stringify([createOpen, customerMode, memberId, memberSearch]));
  const [memberResultsFor, setMemberResultsFor] = useState<string | null>(null);
  const [productResultsFor, setProductResultsFor] = useState<string | null>(null);
  const [successInvoice, setSuccessInvoice] = useState<InvoiceRow | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancellationReason, setCancellationReason] = useState("");

  // Membership fee collection state
  const [memberFees, setMemberFees] = useState<MembershipFee[]>([]);
  const [paidMemberFees, setPaidMemberFees] = useState<MembershipFee[]>([]);
  const [feeRefresh, setFeeRefresh] = useState(0);
  const [feePreview, setFeePreview] = useState<{ blocking: string | null; token: string; fees: [string, string, string, number, string, string, string][] } | null>(null);
  const [feePreviewBusy, setFeePreviewBusy] = useState(false);
  const [outstandingPage, setOutstandingPage] = useState(0);
  const [outstandingLedger, setOutstandingLedger] = useState<{
    fees: (MembershipFee & { member_id: string; full_name: string })[];
    hasNext: boolean;
  } | null>(null);
  const [outstandingError, setOutstandingError] = useState("");

  useEffect(() => {
    if (!outstandingPage) return;
    let active = true;
    setOutstandingError("");
    setOutstandingLedger(null);
    void phpGet<NonNullable<typeof outstandingLedger>>(`/membership/outstanding?page=${outstandingPage}`).then(
      (data) => { if (active) setOutstandingLedger(data); },
      (error: Error) => { if (active) setOutstandingError(error.message); }
    );
    return () => { active = false; };
  }, [outstandingPage, feeRefresh, message]);
  const [zeroAmountFeeCount, setZeroAmountFeeCount] = useState(0);
  const [selectedFeeIds, setSelectedFeeIds] = useState<number[]>([]);
  const [requestedFeeId, setRequestedFeeId] = useState<number>();
  const [memberFeesLoading, setMemberFeesLoading] = useState(false);
  const [feeCollectionError, setFeeCollectionError] = useState("");

  // Load member's unpaid membership fees when member is selected
  useEffect(() => {
    setFeePreview(null);
    setPaidMemberFees([]);
    setZeroAmountFeeCount(0);
    if (!createOpen || !memberId || lineType !== "membership_fee_collection") {
      setMemberFeesLoading(false);
      setMemberFees([]);
      setSelectedFeeIds([]);
      return;
    }
    let alive = true;
    setMemberFees([]);
    setSelectedFeeIds([]);
    setMemberFeesLoading(true);
    setFeeCollectionError("");
    // Use the SECURITY DEFINER RPC instead of selecting membership_fees
    // directly: the table has RLS enabled, so a direct select can return zero
    // rows even when the member has outstanding fees.
    const feeRequest = usePhpApi
      ? phpGet<{ outstanding_fees: MembershipFee[] | null; paid_fees?: MembershipFee[] | null }>(`/members/fees?id=${memberId}`)
        .then((data) => ({ data, error: null }), (error: Error) => ({ data: null, error }))
      : supabase.rpc("get_member_membership_fee_status", { p_member_id: Number(memberId) });
    void feeRequest
      .then(({ data, error }) => {
        if (!alive) return;
        setMemberFeesLoading(false);
        if (error) {
          setFeeCollectionError(error.message);
          setMemberFees([]);
          return;
        }
        const outstandingFees = (data?.outstanding_fees ?? []) as MembershipFee[];
        setPaidMemberFees((data?.paid_fees ?? []) as MembershipFee[]);
        setZeroAmountFeeCount(outstandingFees.filter(isZeroAmountFee).length);
        const fees = outstandingFees.filter(isPayableFee).map((fee) => ({
          ...fee,
          currency_code: fee.currency_code ?? settings.currency_code,
        }));
        setMemberFees(fees);
        const initialFee = requestedFeeId === undefined
          ? fees[0]
          : fees.find((fee) => fee.id === requestedFeeId);
        setSelectedFeeIds(initialFee ? [initialFee.id] : []);
        if (requestedFeeId !== undefined && !initialFee) {
          setCreateError("The requested fee period is no longer payable. Review the current outstanding periods.");
        }
      });
    return () => { alive = false; };
  }, [createOpen, memberId, lineType, requestedFeeId, settings.currency_code, feeRefresh]);

  const reviewFeeSchedule = async (mode: "preview" | "apply") => {
    setFeePreviewBusy(true);
    setFeeCollectionError("");
    try {
      const result = await phpPost<NonNullable<typeof feePreview>>("/members/fee-schedule", {
        memberId: Number(memberId), mode, ...(mode === "apply" ? { token: feePreview?.token } : {}),
      });
      if (mode === "apply" && !result.blocking) setFeeRefresh((value) => value + 1);
      else setFeePreview(result);
    } catch (error) {
      setFeeCollectionError(error instanceof Error ? error.message : "Could not review the fee schedule.");
    } finally {
      setFeePreviewBusy(false);
    }
  };

  const billEmail = useBillEmail([...invoices, ...(detail ? [detail] : [])], settings.bill_sender_email, setMessage);
  const beginRequest = useLatestRequest(JSON.stringify([search, dateFrom, dateTo, page, paymentFilter, statusFilter]));
  const load = async () => {
    if (search !== debouncedSearch) return;
    const isCurrent = beginRequest();
    setResultsLoading(true);
    if (usePhpApi) {
      const query = new URLSearchParams({ search: debouncedSearch, from: dateFrom, to: dateTo, paymentStatus: paymentFilter,
        invoiceStatus: statusFilter, offset: String((page - 1) * 10), limit: "10" });
      try {
        const [result, config, training] = await Promise.all([
          phpGet<{ invoices: InvoiceRow[]; count: number; summary: typeof billingSummary }>(`/invoices?${query}`),
          phpGet<{ settings: BillingSettings }>("/admin/settings"),
          phpGet<{ plans: BillablePlan[] }>("/invoices/training-plans"),
        ]);
        if (!isCurrent()) return;
        setInvoices(result.invoices);
        setInvoiceCount(result.count);
        setBillingSummary(result.summary);
        setSettings((current) => ({ ...current, ...config.settings }));
        setTrainingPlans(training.plans);
      } catch (error) {
        if (isCurrent()) setMessage(error instanceof Error ? error.message : "Could not load billing.");
      } finally {
        if (isCurrent()) { setLoading(false); setResultsLoading(false); }
      }
      return;
    }
    let invoiceQuery = supabase.from("invoices").select("*, invoice_email_deliveries(status)", { count: "exact" });
    if (debouncedSearch.trim()) {
      const term = normalizeNameSearch(debouncedSearch);
      invoiceQuery = invoiceQuery.filter("customer_name", "imatch", namePrefixPattern(term));
    }
    if (paymentFilter !== "all") invoiceQuery = invoiceQuery.eq("payment_status", paymentFilter);
    if (statusFilter !== "all") invoiceQuery = invoiceQuery.eq("invoice_status", statusFilter);
    if (dateFrom) invoiceQuery = invoiceQuery.gte("billing_date", dateFrom);
    if (dateTo) invoiceQuery = invoiceQuery.lte("billing_date", dateTo);
    const invoiceFrom = (page - 1) * 10;
    const [i, s, pricing, training] = await Promise.all([
      invoiceQuery.order("created_at", { ascending: false }).order("id", { ascending: false }).range(invoiceFrom, invoiceFrom + 9),
      supabase.from("admin_settings").select("*").eq("id", 1).maybeSingle(),
      supabase.from("pricing_items").select("id,title,price,is_active").eq("kind", "plan").eq("is_active", true).order("sort_order"),
      supabase.from("personal_training_plans").select("id,title:name,price:details,is_active").eq("is_active", true).order("sort_order"),
    ]);
    if (!isCurrent()) return;
    const issue = i.error ?? s.error ?? pricing.error ?? training.error;
    if (issue) setMessage(issue.message);
    setInvoices((i.data ?? []) as InvoiceRow[]);
    setInvoiceCount(i.count ?? 0);
    setMembershipPlans((pricing.data ?? []) as BillablePlan[]);
    setTrainingPlans((training.data ?? []) as BillablePlan[]);
    if (s.data) setSettings((x) => ({ ...x, ...(s.data as BillingSettings) }));
    const summary = await supabase.rpc("admin_billing_summary");
    if (!isCurrent()) return;
    if (summary.data) setBillingSummary(summary.data as typeof billingSummary);
    setLoading(false); setResultsLoading(false);
  };
  useEffect(() => {
    const timeout = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timeout);
  }, [dateFrom, dateTo, page, paymentFilter, search, debouncedSearch, statusFilter]);
  useEffect(() => {
    const term = normalizeNameSearch(debouncedMemberSearch);
    if (!createOpen || customerMode !== "member" || memberId || !term || memberSearch !== debouncedMemberSearch) return;
    const isCurrent = beginMemberSearch();
    const request = usePhpApi
      ? phpGet<{ members: MemberRow[] }>(`/members?${new URLSearchParams({ search: term, enabled: "active", sort: "name_asc", limit: "8" })}`)
        .then(({ members }) => ({ data: members, error: null }), (error: Error) => ({ data: null, error }))
      : supabase.from("members").select("*").is("deleted_at", null).eq("is_active", true)
        .filter("full_name", "imatch", namePrefixPattern(term)).order("full_name").order("id").limit(8);
    void request
      .then(({ data, error }) => {
        if (!isCurrent()) return;
        setMembers((data ?? []) as MemberRow[]);
        setMemberResultsFor(memberSearch);
        if (error) setCreateError(error.message);
      });
  }, [createOpen, customerMode, memberId, memberSearch, debouncedMemberSearch]);
  useEffect(() => {
    if (!createOpen || lineType !== "product") return;
    let alive = true;
    const timeout = window.setTimeout(async () => {
      if (usePhpApi) {
        try {
          const query = new URLSearchParams({ search: productSearch.trim(), active: "active", tracked: "yes", limit: "10" });
          const { products } = await phpGet<{ products: (InventoryProduct & { variants: InventoryVariant[] })[] }>(`/inventory/catalog?${query}`);
          if (!alive) return;
          setProducts(products);
          setVariants(products.flatMap((product) => product.variants.filter((variant) => variant.is_active).map((variant) => ({
            ...variant, current_quantity: Number(variant.current_quantity),
          }))));
        } catch (error) {
          if (alive) { setProducts([]); setVariants([]); setCreateError(error instanceof Error ? error.message : "Could not load products."); }
        } finally {
          if (alive) setProductResultsFor(productSearch);
        }
        return;
      }
      const { data, error } = await supabase.rpc("admin_inventory_page", {
        p_search: productSearch.trim(), p_category: "all", p_stock: "all", p_active: "active", p_offset: 0, p_limit: 10,
      });
      if (!alive) return;
      if (error) { setProducts([]); setVariants([]); setProductResultsFor(productSearch); setCreateError(error.message); return; }
      const rows = ((data as { rows?: Array<{ product: InventoryProduct; variant: InventoryVariant }> } | null)?.rows ?? []);
      setProducts(Array.from(new Map(rows.map((row) => [row.product.id, row.product])).values()));
      setVariants(rows.map((row) => row.variant));
      setProductResultsFor(productSearch);
    }, 350);
    return () => { alive = false; window.clearTimeout(timeout); };
  }, [createOpen, lineType, productSearch, productCustomerType]);
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(invoiceCount / pageSize));
  const pageInvoices = invoices;
  const automaticPrice = majorToMinor(linePrice, settings.currency_minor_unit);
  const billLines = lineType === "product" ? lines : lineType === "membership_fee_collection" ? [] : automaticPrice !== null && lineDescription.trim() ? [{ key: "automatic", itemType: lineType, productId: null, variantId: null, description: lineDescription.trim(), quantity: 1, unitPriceMinor: automaticPrice, discountMinor: 0 } satisfies DraftLine] : [];
  const totals = calculateInvoiceTotals(
    billLines,
    majorToMinor(discount, settings.currency_minor_unit) ?? 0,
    settings.tax_enabled,
    settings.tax_rate_basis_points,
  );
  const selectedFeeLines = memberFees.filter((fee) => selectedFeeIds.includes(fee.id)).map((fee): DraftLine => ({
    key: String(fee.id), itemType: "membership", productId: null, variantId: null,
    description: formatBillingPeriodFromDueDate(fee.due_date), quantity: 1,
    unitPriceMinor: fee.amount_minor - fee.paid_amount_minor, discountMinor: 0,
  }));
  const phpPartialFee = usePhpApi && lineType === "membership_fee_collection" && paymentTouched;
  const feePrincipal = phpPartialFee ? majorToMinor(paymentAmount, settings.currency_minor_unit) : null;
  const fullFeeTotals = calculateInvoiceTotals(selectedFeeLines, 0, settings.tax_enabled, settings.tax_rate_basis_points);
  const effectiveTotals = phpPartialFee && feePrincipal !== null
    ? calculateInvoiceTotals([{ quantity: 1, unitPriceMinor: feePrincipal, discountMinor: 0 } as DraftLine], 0, settings.tax_enabled, settings.tax_rate_basis_points)
    : lineType === "membership_fee_collection"
    ? fullFeeTotals
    : totals;
  const collectingMembershipFees = lineType === "membership_fee_collection";
  const receivedMinor = collectingMembershipFees || !paymentTouched
    ? effectiveTotals.totalMinor
    : majorToMinor(paymentAmount, settings.currency_minor_unit) ?? 0;
  const openCreate = useCallback((member?: MemberRow, feeId?: number) => {
    setRequestedFeeId(feeId);
    setCustomerMode("member");
    setMemberId(member ? String(member.id) : "");
    setCustomerName(member?.full_name ?? "");
    setCustomerPhone(member?.phone ?? "");
    setCustomerEmail(member?.email ?? "");
    setDueDate(today);
    setNotes("");
    setLines([]);
    setProductCustomerType("general");
    setDiscount("0");
    setPaymentAmount("0");
    setPaymentTouched(false);
    setSelectedPlanId("");
    setMemberSearch(member ? `${member.full_name} (${member.member_id})` : "");
    setMembers([]);
    setMemberResultsFor(null);
    setMemberFees([]);
    setSelectedFeeIds([]);
    setFeeCollectionError("");
    setPaymentMethod("cash");
    setLineType("membership_fee_collection");
    setLineDescription("");
    setLinePrice("");
    setLineVariant("");
    setProductSearch("");
    setCreateError("");
    setCreateOpen(true);
    if (member) {
      setLineType("membership_fee_collection");
      setLineDescription(
        `${member.membership_type.charAt(0).toUpperCase() + member.membership_type.slice(1)} membership fee`,
      );
    }
  }, [today]);
  const { memberId: redirectedMemberId, feeId: redirectedFeeId } = (location.state as LocationState | null) ?? {};
  useEffect(() => {
    if (loading || !redirectedMemberId) return;
    let active = true;
    const request = usePhpApi
      ? phpGet<{ member: MemberRow }>(`/members/details?id=${redirectedMemberId}`)
        .then(({ member }) => ({ data: member.is_active && !member.deleted_at ? member : null, error: null }), (error: Error) => ({ data: null, error }))
      : supabase.from("members").select("*").eq("id", redirectedMemberId)
        .is("deleted_at", null).eq("is_active", true).maybeSingle();
    void request
      .then(({ data, error }) => {
        if (!active) return;
        if (data) openCreate(data as MemberRow, redirectedFeeId);
        else setMessage(error?.message ?? "The selected member is unavailable.");
        navigate(location.pathname, { replace: true, state: null });
      });
    return () => { active = false; };
  }, [loading, redirectedMemberId, redirectedFeeId, openCreate, navigate, location.pathname]);
  useEffect(() => {
    if (loading || redirectedMemberId) return;
    const mode = searchParams.get("mode");
    if (
      mode !== "shop" &&
      mode !== "membership_fee_collection" &&
      searchParams.get("action") !== "new"
    )
      return;
    const timeout = window.setTimeout(() => {
      openCreate();
      if (mode === "shop") {
        setLineType("product");
        setCustomerMode("walkin");
        setCustomerName("Walk-in Customer");
      }
      if (mode === "membership_fee_collection") {
        setLineType("membership_fee_collection");
        setCustomerMode("member");
      }
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [loading, openCreate, searchParams, redirectedMemberId]);
  const selectMember = (value: string) => {
    setRequestedFeeId(undefined);
    setMemberId(value);
    const member = members.find((m) => m.id === Number(value));
    if (member) {
      setCustomerName(member.full_name);
      setCustomerPhone(member.phone);
      setCustomerEmail(member.email ?? "");
      setLineDescription(
        `${member.membership_type.charAt(0).toUpperCase() + member.membership_type.slice(1)} membership fee`,
      );
      const memberPlan = membershipPlans.find((plan) =>
        plan.title.toLowerCase().includes(member.membership_type.toLowerCase()),
      );
      if (memberPlan) {
        setSelectedPlanId(String(memberPlan.id));
        setLineDescription(memberPlan.title);
        setLinePrice(displayPriceToInput(memberPlan.price));
      }
    }
  };
  const selectVariant = (value: string) => {
    setLineVariant(value);
    const variant = variants.find((v) => v.id === Number(value));
    const product = variant
      ? products.find((p) => p.id === variant.product_id)
      : null;
    if (variant && product) {
      const description = `${product.title}${variant.name !== "Default" ? ` — ${variant.name}` : ""}`;
      let unitPriceMinor: number;
      try { unitPriceMinor = inventoryPrice(product, variant, productCustomerType); }
      catch (error) { setCreateError(error instanceof Error ? error.message : "Invalid product price."); return; }
      const unitCostMinor = variant.cost_price_minor ?? product.cost_price_minor ?? null;
      setLines((current) => current.some((line) => line.variantId === variant.id && line.customerType === productCustomerType) ? current : [...current, { key: makeKey(), itemType: "product", productId: product.id, variantId: variant.id, description, customerType: productCustomerType, quantity: 1, unitPriceMinor, unitCostMinor, discountMinor: 0 }]);
    }
  };
  const createInvoice = async () => {
    if (saving || paymentInFlight.current) return;
    if (usePhpApi && (!recoveryReady || recoveredAttempt)) return;
    if (usePhpApi && pendingAttempt) return completePhpAttempt(pendingAttempt);
    if (!usePhpApi && !billNumber.ready) { setCreateError(billNumber.error || "Bill number is not ready. Please wait and try again."); return; }
    setCreateError("");
    if (customerMode === "member" && !memberId) {
      setCreateError("Select a gym member from the search results before creating the bill.");
      return;
    }
    if (!customerName.trim()) {
      setCreateError("Enter or select a customer name.");
      return;
    }
    if (lineType === "product" && lines.length === 0) {
      setCreateError("Select at least one shop product for this bill.");
      return;
    }
    if (lineType !== "product" && lineType !== "membership_fee_collection" && !lineDescription.trim()) {
      setCreateError(
        lineType === "miscellaneous"
          ? "Enter what this charge is for."
          : "Choose a plan before creating the bill.",
      );
      return;
    }
    if ((lineType !== "membership_fee_collection" && billLines.length === 0) || effectiveTotals.totalMinor <= 0) {
      setCreateError("Enter an amount greater than zero.");
      return;
    }
    if (usePhpApi) {
      let path: string;
      let payload: object;
      if (collectingMembershipFees) {
        if (!memberId || !selectedFeeIds.length || memberFeesLoading ||
          (phpPartialFee && (feePrincipal === null || feePrincipal <= 0 || feePrincipal > fullFeeTotals.subtotalMinor))) {
          setCreateError("Choose payable periods and enter a fee amount within the outstanding balance.");
          return;
        }
        path = "/membership/payments";
        payload = { memberId: Number(memberId), feeIds: selectedFeeIds, paymentMethod,
          amountMinor: feePrincipal, paymentDate: today, expectedTotalMinor: effectiveTotals.totalMinor, notes: notes.trim() || null };
      } else if (lineType === "product") {
        const initial = paymentTouched ? majorToMinor(paymentAmount, settings.currency_minor_unit) : totals.totalMinor;
        if (initial === null || initial < 0 || initial > totals.totalMinor || (initial < totals.totalMinor && !dueDate)) {
          setCreateError("Enter a valid payment amount and select a due date for any remaining balance.");
          return;
        }
        let discountRemaining = totals.discountMinor - lines.reduce((sum, line) => sum + line.discountMinor, 0);
        const items = lines.map((line) => {
          const extra = Math.min(discountRemaining, Math.max(0, calculateLineSubtotal(line) - line.discountMinor));
          discountRemaining -= extra;
          return { variantId: line.variantId, quantity: String(line.quantity), customerType: line.customerType,
            discountMinor: line.discountMinor + extra, expectedUnitPriceMinor: line.unitPriceMinor };
        });
        path = "/invoices/products/issue";
        payload = { memberId: memberId ? Number(memberId) : null, customerName, customerPhone, customerEmail,
          notes: notes.trim() || null, paymentMinor: initial, paymentMethod, dueDate: dueDate || null,
          expectedTotalMinor: totals.totalMinor, lines: items };
      } else {
        const initial = paymentTouched ? majorToMinor(paymentAmount, settings.currency_minor_unit) : totals.totalMinor;
        if (initial === null || initial > totals.totalMinor || (initial < totals.totalMinor && !dueDate) ||
          automaticPrice === null || (lineType === "personal_training" && !selectedPlanId)) {
          setCreateError("Select a valid charge, payment amount and due date for any remaining balance.");
          return;
        }
        path = "/invoices/services/issue";
        payload = { memberId: memberId ? Number(memberId) : null, customerName, customerPhone, customerEmail,
          notes: notes.trim() || null, paymentMinor: initial, paymentMethod, dueDate: dueDate || null,
          expectedTotalMinor: totals.totalMinor, service: {
            kind: lineType, planId: lineType === "personal_training" ? Number(selectedPlanId) : null,
            description: lineDescription.trim(), unitPriceMinor: automaticPrice, discountMinor: totals.discountMinor,
          } };
      }
      await completePhpAttempt({ key: crypto.randomUUID(), path, payload });
      return;
    }

    // Handle membership fee collection separately
    if (lineType === "membership_fee_collection") {
      if (submittingFee.current || memberFeesLoading) return;
      if (selectedFeeIds.length === 0) {
        setCreateError("Select at least one fee period to collect.");
        return;
      }
      if (!memberId) {
        setCreateError("Select a member before collecting membership fees.");
        return;
      }
      if (!paymentMethod) {
        setCreateError("Select a payment method.");
        return;
      }
      submittingFee.current = true;
      setSaving(true);
      try {
        const { data, error } = await supabase.rpc("record_membership_fee_payment_multi", {
          p_fee_ids: selectedFeeIds,
          p_payment_method: paymentMethod,
          p_payment_date: today,
          p_reference: null,
          p_notes: notes.trim() || null,
        });
        if (error) {
          setCreateError(friendlyAdminError(error.message));
          return;
        }
        setCreateOpen(false);
        setSelectedFeeIds([]);
        setMemberFees([]);
        const issuedNumber = data.invoice_number ?? (await supabase.from("invoices")
          .select("invoice_number").eq("id", data.invoice_id).maybeSingle()).data?.invoice_number;
        setMessage(issuedNumber ? `Membership fees collected successfully. Invoice: ${issuedNumber}` : "Membership fees collected successfully.");
        await load();
      } catch (error) {
        setCreateError(
          error instanceof Error
            ? `Could not collect membership fees: ${error.message}`
            : "Could not collect membership fees. Check the local Supabase connection and try again.",
        );
      } finally {
        submittingFee.current = false;
        setSaving(false);
      }
      return;
    }

    const initialPayment = paymentTouched
      ? majorToMinor(paymentAmount, settings.currency_minor_unit)
      : totals.totalMinor;
    if (initialPayment === null || initialPayment < 0 || initialPayment > totals.totalMinor) {
      setCreateError("Amount received must be between zero and the bill total.");
      return;
    }
    if (initialPayment < totals.totalMinor && !dueDate) {
      setCreateError("Choose a payment due date for the remaining balance.");
      return;
    }
    setSaving(true);
    try {
      const invoiceRes = await supabase
        .from("invoices")
        .insert({
          invoice_number: billNumber.numberToSave,
          member_ref: memberId ? Number(memberId) : null,
          customer_name: customerName.trim(),
          customer_phone: customerPhone.trim() || null,
          customer_email: customerEmail.trim() || null,
          billing_date: today,
          due_date: dueDate || null,
          currency_code: settings.currency_code,
          discount_minor: totals.discountMinor,
          tax_enabled: settings.tax_enabled,
          tax_label: settings.tax_label,
          tax_rate_basis_points: settings.tax_rate_basis_points,
          notes: notes.trim() || null,
        })
        .select("id")
        .single();
      if (invoiceRes.error) {
        setCreateError(invoiceRes.error.code === "23505" ? "This bill number is already used. Please refresh and try again." : friendlyAdminError(invoiceRes.error.message));
        return;
      }
      const invoiceId = Number(invoiceRes.data.id);
      const itemPayload = billLines.map((line, index) => ({
        invoice_id: invoiceId,
        item_type: line.itemType,
        customer_type: line.itemType === "product" ? (line.customerType ?? "general") : null,
        product_id: line.productId,
        variant_id: line.variantId,
        description: line.description,
        quantity: line.quantity,
        unit_price_minor: line.unitPriceMinor,
        unit_cost_minor: line.unitCostMinor ?? null,
        discount_minor: line.discountMinor,
        tax_minor: index === billLines.length - 1 ? totals.taxMinor : 0,
        line_total_minor:
          Math.round(line.quantity * line.unitPriceMinor) -
          line.discountMinor +
          (index === billLines.length - 1 ? totals.taxMinor : 0),
        sort_order: index,
      }));
      const itemsRes = await supabase.from("invoice_items").insert(itemPayload);
      if (itemsRes.error) {
        setCreateError(`The draft was created, but its items could not be saved: ${friendlyAdminError(itemsRes.error.message)} Please cancel it from the bill list and try again.`);
        return;
      }
      const finalRes = await supabase.rpc("finalize_invoice", {
        p_invoice_id: invoiceId,
        p_payment_amount_minor: initialPayment,
        p_payment_method: paymentMethod,
        p_payment_reference: null,
      });
      if (finalRes.error) {
        setCreateError(
          friendlyAdminError(
            finalRes.error.message,
            lineDescription || "product",
          ),
        );
        await load();
        return;
      }
      setCreateOpen(false);
      setMessage("Invoice issued successfully.");
      await load();
      const created = (
        Array.isArray(finalRes.data) ? finalRes.data[0] : finalRes.data
      ) as InvoiceRow | undefined;
      if (created) {
        setSuccessInvoice(created);
        void showDetail(created);
      }
    } catch (error) {
      setCreateError(
        error instanceof Error
          ? `Could not create the bill: ${error.message}`
          : "Could not create the bill. Check the local Supabase connection and try again.",
      );
    } finally {
      setSaving(false);
    }
  };
  const readPhpReceipt = async (id: number, source?: InvoiceRow) => {
    const request = ++receiptRequest.current;
    setDetailItems([]);
    setDetailPayments([]);
    setDetailFeeBalance(null);
    const result = await phpGet<PhpReceipt>(`/invoices/receipt?id=${id}`);
    if (request !== receiptRequest.current) return;
    setDetail({ ...source, ...result.invoice });
    setDetailItems(result.items);
    setDetailPayments(result.payments);
    if (result.invoice.php_membership && result.invoice.member_ref) {
      try {
        const { summary } = await phpGet<{ summary: { total_due: number } }>(`/members/fees?id=${result.invoice.member_ref}`);
        if (request === receiptRequest.current) setDetailFeeBalance(summary.total_due);
      } catch {
        if (request === receiptRequest.current) setMessage("The receipt is available. Could not refresh the membership fee balance.");
      }
    }
  };
  const changeAttempt = <T,>(action: string, key: string, snapshot?: BillingAttempt) =>
    phpPost<T>("/billing/attempt/change", { action, key, ...(snapshot ? { path: snapshot.path, payload: snapshot.payload } : {}) });

  const submitSnapshot = async (snapshot: BillingAttempt) => {
    await changeAttempt("prepare", snapshot.key, snapshot);
    return changeAttempt<AttemptResult>("execute", snapshot.key);
  };

  const closeAttempt = async (action: "discard" | "dismiss", key: string) => {
    try {
      await changeAttempt(action, key);
      return true;
    } catch (error) {
      try {
        const { attempt } = await phpGet<{ attempt: RecoveredAttempt | null }>("/billing/attempt");
        setRecoveredAttempt(attempt);
        if (!attempt) return true;
      } catch {
        // Keep the local snapshot when the server outcome cannot be checked.
      }
      setRecoveryError(error instanceof Error ? error.message : "Could not resolve the payment attempt.");
      return false;
    }
  };

  const resolveRecovered = async (action: "execute" | "discard" | "dismiss") => {
    if (!recoveredAttempt || paymentInFlight.current) return;
    paymentInFlight.current = true;
    setRecoveryBusy(true);
    setRecoveryError("");
    try {
      if (action === "execute") {
        await changeAttempt<AttemptResult>(action, recoveredAttempt.key);
        const { attempt } = await phpGet<{ attempt: RecoveredAttempt | null }>("/billing/attempt");
        setRecoveredAttempt(attempt);
        await load();
      } else if (await closeAttempt(action, recoveredAttempt.key)) {
        setRecoveredAttempt(null);
      }
    } catch (error) {
      setRecoveryError(error instanceof Error ? error.message : "Could not resolve the payment attempt.");
    } finally {
      paymentInFlight.current = false;
      setRecoveryBusy(false);
    }
  };

  const completePhpAttempt = async (attempt: BillingAttempt) => {
    if (paymentInFlight.current) return;
    paymentInFlight.current = true;
    setPendingAttempt(attempt);
    setSaving(true);
    setCreateError("");
    let issued: AttemptResult;
    try {
      issued = await submitSnapshot(attempt);
    } catch (error) {
      const definitive = error instanceof PhpApiError && [409, 422].includes(error.status);
      setCreateError(definitive ? error.message : "Payment confirmation was interrupted. Retry the original request to check its result.");
      return;
    } finally {
      paymentInFlight.current = false;
      setSaving(false);
    }
    setCreateOpen(false);
    setPendingAttempt(null);
    setMemberFees([]);
    setSelectedFeeIds([]);
    setMessage(`Invoice ${issued.invoice_number} was issued.`);
    try {
      await Promise.all([load(), readPhpReceipt(issued.invoice_id)]);
      await closeAttempt("dismiss", attempt.key);
    } catch {
      setRecoveredAttempt({ key: attempt.key, path: attempt.path, status: "committed", result: issued });
      setMessage(`Invoice ${issued.invoice_number} was issued. Open it from the list to view the receipt.`);
    }
  };
  const showDetail = async (invoice: InvoiceRow) => {
    if (usePhpApi) {
      try { await readPhpReceipt(invoice.id, invoice); }
      catch (error) { setMessage(error instanceof Error ? error.message : "Invoice detail failed."); }
      return;
    }
    setDetail(invoice);
    const [items, payments] = await Promise.all([
      supabase
        .from("invoice_items")
        .select("*")
        .eq("invoice_id", invoice.id)
        .order("sort_order"),
      supabase
        .from("invoice_payments")
        .select("*")
        .eq("invoice_id", invoice.id)
        .order("created_at"),
    ]);
    if (items.error || payments.error)
      setMessage(
        items.error?.message ??
        payments.error?.message ??
        "Invoice detail failed.",
      );
    setDetailItems((items.data ?? []) as InvoiceItemRow[]);
    setDetailPayments((payments.data ?? []) as InvoicePaymentRow[]);
  };
  const recordPayment = async () => {
    if (!detail || paymentInFlight.current) return;
    if (usePhpApi && (!recoveryReady || recoveredAttempt)) return;
    const amount = majorToMinor(newPayment, settings.currency_minor_unit);
    if (!balanceAttempt && (amount === null || amount <= 0 || amount > detail.balance_minor)) {
      if (usePhpApi) setBalanceError("Payment must be positive and cannot exceed the balance.");
      else setMessage("Payment must be positive and cannot exceed the balance.");
      return;
    }
    if (usePhpApi) {
      const attempt = balanceAttempt ?? { key: crypto.randomUUID(), path: "/invoices/payments",
        payload: { invoiceId: detail.id, amountMinor: amount, paymentMethod: newPaymentMethod } };
      paymentInFlight.current = true;
      setBalanceAttempt(attempt);
      setBalanceError("");
      setSaving(true);
      try {
        await submitSnapshot(attempt);
      } catch (error) {
        const definitive = error instanceof PhpApiError && [409, 422].includes(error.status);
        setBalanceError(definitive ? error.message : "Payment confirmation was interrupted. Retry the original payment.");
        return;
      } finally {
        paymentInFlight.current = false;
        setSaving(false);
      }
      setBalanceAttempt(null);
      setPaymentOpen(false);
      setNewPayment("");
      setMessage("Payment recorded.");
      try {
        await Promise.all([load(), readPhpReceipt(detail.id, detail)]);
        await closeAttempt("dismiss", attempt.key);
      }
      catch {
        setRecoveredAttempt({ key: attempt.key, path: attempt.path, status: "committed", result: { invoice_id: detail.id } });
        setMessage("Payment recorded. Reopen the receipt to see the updated balance.");
      }
      return;
    }
    if (amount === null) return;
    const { error } = await supabase.rpc("record_invoice_payment", {
      p_invoice_id: detail.id,
      p_amount_minor: amount,
      p_payment_method: newPaymentMethod,
      p_payment_date: today,
      p_reference: null,
      p_notes: null,
    });
    if (error) {
      setMessage(friendlyAdminError(error.message));
      return;
    }
    setPaymentOpen(false);
    setNewPayment("");
    setMessage("Payment recorded.");
    await load();
    const { data } = await supabase
      .from("invoices")
      .select("*")
      .eq("id", detail.id)
      .single();
    if (data) await showDetail(data as InvoiceRow);
  };
  const cancelInvoice = async () => {
    if (!detail || !cancellationReason.trim()) return;
    if (usePhpApi) {
      if (paymentInFlight.current || (!detail.php_product && !detail.php_membership && !detail.legacy_source)) return;
      paymentInFlight.current = true;
      try {
        await phpPost(detail.php_membership ? "/membership/cancel-invoice" : "/invoices/products/cancel", {
          invoiceId: detail.id, reason: cancellationReason.trim(),
        });
        setCancelOpen(false);
        setCancellationReason("");
        setMessage(`Bill ${detail.invoice_number ?? ""} cancelled.`);
        await Promise.all([load(), readPhpReceipt(detail.id, detail)]);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not cancel the invoice.");
      } finally {
        paymentInFlight.current = false;
      }
      return;
    }
    const { error } = await supabase.rpc("cancel_invoice", {
      p_invoice_id: detail.id,
      p_reason: cancellationReason.trim(),
    });
    if (error) {
      setMessage(friendlyAdminError(error.message));
      return;
    }
    setCancelOpen(false);
    setCancellationReason("");
    setMessage(
      `Bill ${detail.invoice_number ?? ""} cancelled. Any sold products were returned to stock.`,
    );
    await load();
    const { data } = await supabase
      .from("invoices")
      .select("*")
      .eq("id", detail.id)
      .single();
    if (data) await showDetail(data as InvoiceRow);
  };
  if (loading) return <AdminLoading label="Loading billing" />;
  return (
    <div className="space-y-6">
      <AdminPageHeader
        eyebrow="Sales and collections"
        title="Bills & Payments"
        description="Record membership payments, make shop sales and print bills."
        actions={
          <AdminButton variant="primary" disabled={!recoveryReady || Boolean(recoveredAttempt)} onClick={() => openCreate()}>
            <FilePlus2 className="h-4 w-4" />
            New Bill
          </AdminButton>
        }
      />
      {recoveryError && <AdminNotice tone="danger">{recoveryError}</AdminNotice>}
      {recoveredAttempt && <AdminNotice tone="warning" title={recoveredAttempt.result ? "Recovered payment" : "Unfinished payment"}>
        <p>{recoveredAttempt.result
          ? `The original invoice ${recoveredAttempt.result.invoice_number ?? ""} was already recorded.`
          : "The original request is saved. Retry it before entering a new payment."}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {recoveredAttempt.result ? <>
            <AdminButton disabled={recoveryBusy} onClick={() => {
              const id = recoveredAttempt.result?.invoice_id;
              if (id) void readPhpReceipt(id).catch(() => setRecoveryError("Could not load the receipt."));
            }}>Open original receipt</AdminButton>
            <AdminButton disabled={recoveryBusy} onClick={() => void resolveRecovered("dismiss")}>Acknowledge</AdminButton>
          </> : <>
            <AdminButton disabled={recoveryBusy} onClick={() => void resolveRecovered("execute")}>Retry saved payment</AdminButton>
            <AdminButton disabled={recoveryBusy} onClick={() => {
              if (window.confirm("Discard this uncommitted payment attempt?")) void resolveRecovered("discard");
            }}>Discard attempt</AdminButton>
          </>}
        </div>
      </AdminNotice>}
      {message ? (
        <AdminNotice
          tone={
            message.includes("success") ||
              message.includes("recorded") ||
              message.includes("cancelled")
              ? "success"
              : "danger"
          }
        >
          {message}
        </AdminNotice>
      ) : null}
      <div className="grid grid-rows-2 grid-cols-3 gap-3">
        <AdminMetricCard
          label="Revenue today"
          value={formatMoney(billingSummary.revenue_today, settings.currency_code)}
          icon={Banknote}
        />
        <AdminMetricCard
          label="Revenue this month"
          value={formatMoney(billingSummary.revenue_month, settings.currency_code)}
          icon={WalletCards}
        />
        <AdminMetricCard
          label="Invoices today"
          value={String(billingSummary.invoices_today)}
          icon={ReceiptText}
        />
        <AdminMetricCard
          label="Unpaid"
          value={String(billingSummary.unpaid)}
          icon={ReceiptText}
        />
        <AdminMetricCard
          label="Partially paid"
          value={String(billingSummary.partially_paid)}
          icon={ReceiptText}
        />
        <AdminMetricCard
          label="Outstanding"
          value={formatMoney(billingSummary.outstanding, settings.currency_code)}
          icon={Banknote}
        />
      </div>
      {usePhpApi && <AdminCard>
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-semibold text-white">Outstanding membership fees</h2>
          <AdminButton type="button" variant="secondary" onClick={() => setOutstandingPage(outstandingPage ? 0 : 1)}>
            {outstandingPage ? "Hide fee ledger" : "View fee ledger"}
          </AdminButton>
        </div>
        {outstandingPage > 0 && (
          outstandingError ? <AdminNotice tone="danger">{outstandingError}</AdminNotice> :
          !outstandingLedger ? <AdminLoading label="Loading outstanding fees..." /> :
          <div className="mt-3 space-y-3">
            {outstandingLedger.fees.length === 0 && <p className="text-sm text-slate-400">There are no recorded outstanding fees on this page.</p>}
            {outstandingLedger.fees.map((fee) => (
              <div key={fee.id} className="rounded border border-slate-800 p-2 text-sm text-slate-300">
                <b className="text-white">{fee.full_name} ({fee.member_id})</b> · {formatBillingPeriodFromDueDate(fee.billing_period_bs ? fee.billing_month : fee.due_date)}
                <div>Due {formatDisplayDate(fee.due_date)} · Original {formatMembershipFeeAmount(fee.amount_minor, fee.currency_code)} · Paid {formatMembershipFeeAmount(fee.paid_amount_minor, fee.currency_code)} · Outstanding {formatMembershipFeeAmount(fee.amount_minor - fee.paid_amount_minor, fee.currency_code)} · {fee.status === "partial" ? "Partially Paid" : fee.status === "overdue" ? "Overdue" : "Unpaid"}</div>
              </div>
            ))}
            <div className="flex gap-2">
              <AdminButton type="button" variant="secondary" disabled={outstandingPage === 1} onClick={() => setOutstandingPage(outstandingPage - 1)}>Previous</AdminButton>
              <AdminButton type="button" variant="secondary" disabled={!outstandingLedger.hasNext} onClick={() => setOutstandingPage(outstandingPage + 1)}>Next</AdminButton>
            </div>
          </div>
        )}
      </AdminCard>}
      <AdminCard padded={false}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-400/10 text-amber-300"><ListFilter className="h-4 w-4" /></span>
            <div><h2 className="text-sm font-black text-white">Filter bills</h2><p className="text-xs text-slate-500">Search or narrow the billing history</p></div>
          </div>
          {search || dateFrom || dateTo || paymentFilter !== "all" || statusFilter !== "all" ? <AdminButton variant="ghost" className="min-h-8 px-2.5 py-1 text-xs" onClick={() => { setSearch(""); setDateFrom(""); setDateTo(""); setPaymentFilter("all"); setStatusFilter("all"); setPage(1); }}><RotateCcw className="h-3.5 w-3.5" />Reset filters</AdminButton> : null}
        </div>
        <div className="grid gap-4 p-4 sm:p-5 xl:grid-cols-[minmax(240px,1.25fr)_minmax(390px,1.6fr)_minmax(165px,.65fr)_minmax(165px,.65fr)] xl:items-end">
          <AdminField label="Search bills">
            <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" /><AdminInput className="pl-9" placeholder="Search by customer name" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div>
          </AdminField>
          <div>
            <div className="mb-1.5 text-xs font-semibold text-slate-300">Billing date range (BS)</div>
            <div className="grid gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
              <AdminBsDateInput value={dateFrom} onChange={(value) => { setDateFrom(value); setPage(1); }} />
              <span className="hidden text-xs font-semibold text-slate-600 sm:block">to</span>
              <AdminBsDateInput value={dateTo} onChange={(value) => { setDateTo(value); setPage(1); }} />
            </div>
          </div>
          <AdminField label="Payment status"><AdminSelect value={paymentFilter} onChange={(e) => { setPaymentFilter(e.target.value); setPage(1); }} options={[{ value: "all", label: "All payments" }, { value: "unpaid", label: "Unpaid" }, { value: "partially_paid", label: "Partially paid" }, { value: "paid", label: "Paid" }]} /></AdminField>
          <AdminField label="Invoice status"><AdminSelect value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }} options={[{ value: "all", label: "All invoices" }, { value: "draft", label: "Draft" }, { value: "issued", label: "Issued" }, { value: "cancelled", label: "Cancelled" }]} /></AdminField>
        </div>
      </AdminCard>
      {resultsLoading || search !== debouncedSearch ? <AdminLoading label="Searching bills..." /> : invoices.length === 0 ? (
        <AdminEmptyState
          title={
            invoiceCount === 0
              ? "No bills created yet"
              : `No bills found${search ? ` for “${search}”` : ""}`
          }
          description={
            invoiceCount === 0
              ? "Create your first membership bill or shop sale."
              : "Try a different customer, bill number or filter."
          }
          action={
            invoiceCount === 0 ? (
              <AdminButton variant="primary" onClick={() => openCreate()}>
                Create First Bill
              </AdminButton>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="grid gap-3 md:hidden">
            {pageInvoices.map((invoice) => (
              <AdminCard key={invoice.id}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <b className="text-white">
                      {invoice.invoice_number ?? `Draft #${invoice.id}`}
                    </b>
                    <p className="mt-1 text-sm text-slate-400">
                      {invoice.customer_name}
                    </p>
                    <p className="text-xs text-slate-500">
                      {formatDisplayDate(invoice.billing_date)}
                    </p>
                  </div>
                  <AdminBadge tone={statusTone(invoice.payment_status)}>
                    {invoice.payment_status.replaceAll("_", " ")}
                  </AdminBadge>
                </div>
                <div className="mt-4 flex items-end justify-between">
                  <b className="text-xl text-white">
                    {formatMoney(invoice.total_minor, invoice.currency_code)}
                  </b>
                  <AdminButton
                    variant="secondary"
                    onClick={() => void showDetail(invoice)}
                  >
                    View Bill
                  </AdminButton>
                  {billEmail.button(invoice)}
                </div>
              </AdminCard>
            ))}
          </div>
          <AdminTableShell>
            <AdminTableScroll>
              <table className="hidden min-w-full text-sm md:table">
                <thead className="bg-slate-900 text-left text-xs uppercase text-slate-500">
                  <tr>
                    {[
                      "Invoice",
                      "Date",
                      "Customer",
                      "Total",
                      "Payment",
                      "Invoice status",
                      "Action",
                    ].map((h) => (
                      <th className="px-4 py-3" key={h}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {pageInvoices.map((invoice) => (
                    <tr key={invoice.id} className="bg-slate-950/60">
                      <td className="px-4 py-4 font-bold text-white">
                        {invoice.invoice_number ?? `Draft #${invoice.id}`}
                      </td>
                      <td className="px-4 py-4 text-slate-300">
                        {formatDisplayDate(invoice.billing_date)}
                      </td>
                      <td className="px-4 py-4 text-slate-300">
                        {invoice.customer_name}
                      </td>
                      <td className="px-4 py-4 text-white">
                        {formatMoney(
                          invoice.total_minor,
                          invoice.currency_code,
                        )}
                      </td>
                      <td className="px-4 py-4">
                        <AdminBadge tone={statusTone(invoice.payment_status)}>
                          {invoice.payment_status.replaceAll("_", " ")}
                        </AdminBadge>
                      </td>
                      <td className="px-4 py-4">
                        <AdminBadge tone={statusTone(invoice.invoice_status)}>
                          {invoice.invoice_status}
                        </AdminBadge>
                      </td>
                      <td className="px-4 py-4">
                        <AdminButton
                          variant="secondary"
                          onClick={() => void showDetail(invoice)}
                        >
                          View
                        </AdminButton>
                        {billEmail.button(invoice)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </AdminTableScroll>
          </AdminTableShell>
        </>
      )}
      <div className="flex items-center justify-between text-sm text-slate-400">
        <span>{invoiceCount} invoices</span>
        <div className="flex items-center gap-2">
          <AdminButton
            variant="secondary"
            disabled={page <= 1}
            onClick={() => setPage((value) => value - 1)}
          >
            Previous
          </AdminButton>
          <span>
            {page} / {pageCount}
          </span>
          <AdminButton
            variant="secondary"
            disabled={page >= pageCount}
            onClick={() => setPage((value) => value + 1)}
          >
            Next
          </AdminButton>
        </div>
      </div>
      <AdminDialog
        open={createOpen && !recoveredAttempt}
        size="2xl"
        title="New Bill"
        description="Choose the customer, what they are paying for, and how they paid."
        onClose={() => { if (!saving && !pendingAttempt) setCreateOpen(false); }}
        footer={
          <div className="space-y-3">
            {createError ? (
              <AdminNotice tone="danger">{createError}</AdminNotice>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <b className="text-lg text-white">
                Total: {formatMoney(effectiveTotals.totalMinor, settings.currency_code)}
              </b>
              <div className="flex gap-2">
                <AdminButton variant="secondary" disabled={saving} onClick={async () => {
                  if (pendingAttempt && !window.confirm("The original payment may already be recorded. Abandon the retry and review the invoice list?")) return;
                  if (pendingAttempt && !await closeAttempt("discard", pendingAttempt.key)) {
                    setCreateError("Could not discard this attempt. Check its status before entering another payment.");
                    return;
                  }
                  setPendingAttempt(null);
                  setCreateOpen(false);
                  if (pendingAttempt) void load();
                }}>{pendingAttempt ? "Abandon retry" : "Cancel"}</AdminButton>
                <AdminButton variant="primary" disabled={!recoveryReady || saving || (!pendingAttempt && (memberFeesLoading || (!usePhpApi && !billNumber.ready) || (lineType === "membership_fee_collection" && selectedFeeIds.length === 0)))} onClick={() => void createInvoice()}>
                  {saving ? "Completing..." : pendingAttempt ? "Retry payment" : "Create Bill"}
                </AdminButton>
              </div>
            </div>
          </div>
        }
      >
        <fieldset className="min-w-0 space-y-6" disabled={usePhpApi && (saving || Boolean(pendingAttempt))}>
          <AdminField label="Bill Number" error={billNumber.error} hint="Auto-generated from settings. This is the next bill number to be used.">
            <AdminInput
              className="min-w-0 flex-1"
              inputMode="numeric"
              maxLength={16}
              disabled
              value={billNumber.value}
              placeholder={billNumber.loading ? "Loading next number..." : "Bill number"}
            />
          </AdminField>
          <section>
            <h3 className="text-sm font-black text-white">Customer</h3>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <button
                type="button"
                aria-pressed={customerMode === "member"}
                onClick={() => {
                  if (customerMode === "member") return;
                  setCustomerMode("member");
                  setMemberSearch("");
                  setCustomerPhone("");
                  setCustomerEmail("");
                  setCustomerName("");
                }}
                className={`min-h-16 rounded-lg border p-3 text-sm font-bold ${customerMode === "member" ? "border-amber-400 bg-amber-400/10 text-white" : "border-slate-800 text-slate-400"}`}
              >
                Gym Member
              </button>
              <button
                type="button"
                aria-pressed={customerMode === "walkin"}
                onClick={() => {
                  if (customerMode === "walkin") return;
                  setCustomerMode("walkin");
                  setCustomerPhone("");
                  setCustomerEmail("");
                  setMemberId("");
                  setCustomerName("Walk-in Customer");
                }}
                className={`min-h-16 rounded-lg border p-3 text-sm font-bold ${customerMode === "walkin" ? "border-amber-400 bg-amber-400/10 text-white" : "border-slate-800 text-slate-400"}`}
              >
                Walk-in Customer
              </button>
            </div>
            <div className="mt-4 grid gap-3 md:grid-cols-2">
              {customerMode === "member" ? (
                <AdminField label="Search member by name">
                  <AdminInput placeholder="Start typing a name" value={memberSearch} onChange={(event) => { setMemberSearch(event.target.value); setMemberId(""); setCustomerName(""); setCustomerPhone(""); setCustomerEmail(""); setMemberResultsFor(null); }} />
                  {memberSearch.trim() && !memberId ? (
                    <div className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-1">
                      {memberResultsFor !== memberSearch ? <p className="p-2 text-sm text-slate-400">Searching members...</p> : members.length === 0 ? <p className="p-2 text-sm text-slate-400">No members found.</p> : null}
                      {(memberResultsFor === memberSearch ? members : []).slice(0, 8).map((member) => (
                        <button key={member.id} type="button" className="block w-full rounded-md px-3 py-2 text-left text-sm text-slate-200 hover:bg-slate-800" onClick={() => { selectMember(String(member.id)); setMemberSearch(`${member.full_name} (${member.member_id})`); }}>
                          {member.full_name} <span className="text-slate-500">{member.member_id}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </AdminField>
              ) : (
                <AdminField label="Customer name">
                  <AdminInput
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                  />
                </AdminField>
              )}
              {customerMode === "member" && memberId ? (
                <div className="space-y-1 text-sm text-slate-300">
                  {customerPhone ? <p>{customerPhone}</p> : null}
                  {customerEmail ? <p>{customerEmail}</p> : null}
                </div>
              ) : null}
              {customerMode === "walkin" ? (
                <AdminField label="Phone" hint="Optional">
                  <AdminInput
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                  />
                </AdminField>
              ) : null}
              {customerMode === "walkin" ? (
                <AdminField label="Email" hint="Optional">
                  <AdminInput
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                  />
                </AdminField>
              ) : null}
            </div>
          </section>
          <section>
            <h3 className="text-sm font-black text-white">
              What are they paying for?
            </h3>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  // { value: "membership", label: "Membership" },
                  { value: "membership_fee_collection", label: "Collect Membership Fee" },
                  { value: "product", label: "Shop Product" },
                  { value: "personal_training", label: "Personal Training" },
                  { value: "miscellaneous", label: "Other" },
                ] as const
              ).map((choice) => (
                <button
                  key={choice.value}
                  type="button"
                  onClick={() => {
                    setLineType(choice.value);
                    setLineVariant("");
                    setSelectedPlanId("");
                    setLineDescription("");
                    setLinePrice("");
                    setPaymentAmount("0");
                    setPaymentTouched(false);
                    setSelectedFeeIds([]);
                  }}
                  className={`min-h-16 rounded-lg border p-3 text-sm font-bold ${lineType === choice.value ? "border-amber-400 bg-amber-400/10 text-white" : "border-slate-800 text-slate-400 hover:text-white"}`}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          </section>
          <AdminCard>
            <div className="space-y-4">
              {lineType === "product" ? (
                <div>
                  <AdminField label="Customer type" hint="Applies to products you add next. Existing lines keep their saved price; remove and re-add a line to change its type."><AdminSelect value={productCustomerType} onChange={(e) => setProductCustomerType(e.target.value as CustomerType)} options={Object.entries(customerTypeLabels).map(([value, label]) => ({ value, label }))} /></AdminField>
                  <AdminField label="Search products">
                    <AdminInput
                      placeholder="Search protein, shirt, creatine..."
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                    />
                  </AdminField>
                  {productResultsFor !== productSearch ? <p className="mt-2 text-sm text-slate-400">Searching products...</p> : null}
                  <div className="mt-3 grid max-h-64 gap-2 overflow-y-auto sm:grid-cols-2">
                    {(productResultsFor === productSearch ? variants : [])
                      .map((variant) => {
                        const product = products.find((item) => item.id === variant.product_id);
                        const price = productCustomerType === "wholesale"
                          ? variant.wholesale_price_minor ?? product?.wholesale_price_minor
                          : variant.selling_price_minor ?? product?.selling_price_minor;
                        const selected = lineVariant === String(variant.id);
                        return (
                          <button
                            key={`${variant.id}-${productCustomerType}`}
                            type="button"
                            disabled={variant.current_quantity <= 0}
                            onClick={() => selectVariant(String(variant.id))}
                            className={`rounded-lg border p-3 text-left ${selected ? "border-amber-400 bg-amber-400/10" : "border-slate-800 bg-slate-950"} disabled:opacity-45`}
                          >
                            <b className="text-sm text-white">
                              {product?.title}
                              {variant.name !== "Default"
                                ? ` — ${variant.name}`
                                : ""}
                            </b>
                            <div className="mt-1 flex justify-between text-xs text-slate-400">
                              <span>
                                {formatMoney(price ?? 0, settings.currency_code)}
                              </span>
                              <span>
                                {variant.current_quantity > 0
                                  ? `${variant.current_quantity} available`
                                  : "Out of stock"}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                  </div>
                </div>
              ) : lineType === "membership_fee_collection" ? (
                <div className="space-y-4">
                  <AdminNotice tone="accent" title="Collect Membership Fee">
                    Select one or more consecutive unpaid months to collect. The total will be calculated automatically.
                  </AdminNotice>
                  {zeroAmountFeeCount > 0 && memberId && !memberFeesLoading ? (
                    <AdminNotice tone="warning" title="Fee periods with a zero amount">
                      {zeroAmountFeeCount} fee {zeroAmountFeeCount === 1 ? "period has" : "periods have"} a zero amount. Check the member's plan and confirm which periods should be charged.
                    </AdminNotice>
                  ) : null}
                  {memberFeesLoading ? (
                    <div className="flex justify-center py-8">
                      <AdminLoading label="Loading unpaid fee periods..." />
                    </div>
                  ) : feeCollectionError ? (
                    <AdminNotice tone="danger">Failed to load fee periods: {feeCollectionError}</AdminNotice>
                  ) : !memberId ? (
                    <AdminEmptyState title="Select a gym member" description="Choose a member to review their outstanding fee periods." />
                  ) : memberFees.length === 0 ? (
                    <AdminEmptyState title="No payable membership fees" description={zeroAmountFeeCount > 0 ? "A positive fee amount is required before Billing can collect a payment." : usePhpApi ? "No payable fee records are available. Review the member’s fee schedule if periods are missing." : "This member has no outstanding membership fees."} />
                  ) : (
                    <>
                      <div className="grid gap-3 md:grid-cols-3">
                        <AdminField label="Member">
                          <AdminInput value={memberSearch || customerName} disabled />
                        </AdminField>
                        <AdminField label="Current Due Date">
                          <AdminInput value={memberFees[0]?.due_date ? formatDisplayDate(memberFees[0].due_date) : "-"} disabled />
                        </AdminField>
                        <AdminField label="Total Outstanding">
                          <AdminInput
                            value={formatMembershipFeeAmount(
                              memberFees.reduce((sum, f) => sum + (f.amount_minor - f.paid_amount_minor), 0),
                              memberFees[0]?.currency_code ?? "NPR"
                            )}
                            disabled
                          />
                        </AdminField>
                      </div>
                      <AdminField label="Select fee periods to collect" hint="Choose one or more consecutive months. Already paid months are not shown.">
                        <div className="grid gap-2 max-h-60 overflow-y-auto">
                          {memberFees.map((fee) => {
                            const isSelected = selectedFeeIds.includes(fee.id);
                            const outstanding = fee.amount_minor - fee.paid_amount_minor;
                            const isOverdue = fee.status === "overdue";
                            return (
                              <label
                                key={fee.id}
                                className={`flex items-center gap-3 rounded-lg border p-3 cursor-pointer transition-colors ${
                                  isSelected
                                    ? "border-amber-400 bg-amber-400/10"
                                    : isOverdue
                                    ? "border-rose-400/30 bg-rose-400/5"
                                    : "border-slate-800 bg-slate-950 hover:border-amber-300"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => {
                                    setSelectedFeeIds((prev) =>
                                      isSelected ? prev.filter((id) => id !== fee.id) : [...prev, fee.id]
                                    );
                                  }}
                                  className="h-4 w-4 accent-amber-400"
                                />
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2 text-sm">
                                    <b className="text-white truncate">{formatBillingPeriodFromDueDate(fee.billing_period_bs ? fee.billing_month : fee.due_date)}</b>
                                    {isOverdue && <AdminBadge tone="danger" className="text-xs">Overdue</AdminBadge>}
                                    {fee.status === "partial" && <AdminBadge tone="warning" className="text-xs">Partially Paid</AdminBadge>}
                                    {fee.status === "unpaid" && <AdminBadge tone="warning" className="text-xs">Unpaid</AdminBadge>}
                                  </div>
                                  <div className="text-xs text-slate-400">
                                    Due: {formatDisplayDate(fee.due_date)} · Original: {formatMembershipFeeAmount(fee.amount_minor, fee.currency_code)} · Paid: {formatMembershipFeeAmount(fee.paid_amount_minor, fee.currency_code)} · Outstanding: <b>{formatMembershipFeeAmount(outstanding, fee.currency_code)}</b>
                                  </div>
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </AdminField>
                      {selectedFeeIds.length > 0 && (
                        <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 p-4">
                          <div className="flex justify-between items-center">
                            <div>
                              <div className="text-sm font-bold text-white">
                                Selected: {selectedFeeIds.length} month{selectedFeeIds.length > 1 ? "s" : ""}
                              </div>
                              <div className="text-xs text-slate-400">
                                  {memberFees.filter((f) => selectedFeeIds.includes(f.id)).map((f) => formatBillingPeriodFromDueDate(f.billing_period_bs ? f.billing_month : f.due_date)).join(", ")}
                              </div>
                            </div>
                            <b className="text-lg text-amber-300">
                              Total: {formatMembershipFeeAmount(
                                memberFees.filter((f) => selectedFeeIds.includes(f.id)).reduce((sum, f) => sum + (f.amount_minor - f.paid_amount_minor), 0),
                                memberFees[0]?.currency_code ?? "NPR"
                              )}
                            </b>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  {usePhpApi && memberId && !memberFeesLoading && (
                    <div className="space-y-2">
                      {paidMemberFees.map((fee) => (
                        <div key={fee.id} className="rounded border border-slate-800 p-2 text-xs text-slate-300">
                          {formatBillingPeriodFromDueDate(fee.billing_period_bs ? fee.billing_month : fee.due_date)} · Paid · Due {formatDisplayDate(fee.due_date)} · Original {formatMembershipFeeAmount(fee.amount_minor, fee.currency_code)} · Paid {formatMembershipFeeAmount(fee.paid_amount_minor, fee.currency_code)} · Outstanding {formatMembershipFeeAmount(0, fee.currency_code)}
                        </div>
                      ))}
                      <AdminButton type="button" variant="secondary" disabled={feePreviewBusy} onClick={() => void reviewFeeSchedule("preview")}>
                        Preview missing fee periods
                      </AdminButton>
                      {feePreview?.blocking ? <AdminNotice tone="warning">{feePreview.blocking}</AdminNotice> : feePreview && (
                        <div className="space-y-2">
                          {feePreview.fees.length === 0 ? <p className="text-sm text-slate-400">No missing periods to add.</p> : (
                            <>
                              <ul className="text-sm text-slate-300">
                                {feePreview.fees.map(([start, period, , amount, currency, due]) => (
                                  <li key={period}>{formatBillingPeriodFromDueDate(start)} · {formatMembershipFeeAmount(amount, currency)} · Due {formatDisplayDate(due)}</li>
                                ))}
                              </ul>
                              <AdminButton type="button" disabled={feePreviewBusy} onClick={() => void reviewFeeSchedule("apply")}>
                                Apply reviewed fees
                              </AdminButton>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : lineType === "membership" || lineType === "personal_training" ? (
                <div className="space-y-3">
                  <div className="grid gap-3 md:grid-cols-2">
                    <AdminField
                      label={lineType === "membership" ? "Membership plan" : "Training plan"}
                      hint={lineType === "membership" ? "Selecting a plan fills its current price automatically." : undefined}
                    >
                      <AdminSelect
                        value={selectedPlanId}
                        onChange={(event) => {
                          const plan = (lineType === "membership" ? membershipPlans : trainingPlans).find((item) => item.id === Number(event.target.value));
                          setSelectedPlanId(event.target.value);
                          setLineDescription(plan?.title ?? "");
                          setLinePrice(plan ? displayPriceToInput(plan.price) : "");
                        }}
                        options={[
                          { value: "", label: "Choose a plan" },
                          ...(lineType === "membership" ? membershipPlans : trainingPlans).map((plan) => ({ value: String(plan.id), label: `${plan.title} — ${plan.price}` })),
                        ]}
                      />
                    </AdminField>
                    <AdminField label={`Amount (${settings.currency_code})`}>
                      <AdminInput type="number" min="0" step="0.01" value={linePrice} onChange={(event) => setLinePrice(event.target.value)} />
                    </AdminField>
                  </div>
                  {lineType === "membership" ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-400">
                      <span>
                        {membershipPlans.length
                          ? "Rates come from Membership Plans. Update a plan there whenever its price changes."
                          : "No active membership plans are available. Add and activate a plan first."}
                      </span>
                      <AdminButton type="button" variant="secondary" onClick={() => navigate("/studio/pricing")}>
                        Manage membership plans
                      </AdminButton>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  <AdminField label="What is this charge for?">
                    <AdminInput value={lineDescription} onChange={(event) => setLineDescription(event.target.value)} />
                  </AdminField>
                  <AdminField label={`Amount (${settings.currency_code})`}>
                    <AdminInput type="number" min="0" step="0.01" value={linePrice} onChange={(event) => setLinePrice(event.target.value)} />
                  </AdminField>
                </div>
              )}
            </div>
          </AdminCard>
          {lineType === "product" && lines.length === 0 ? (
            <AdminEmptyState title="No invoice items" />
          ) : lineType === "product" ? (
            <div className="space-y-2">
              {lines.map((line) => (
                <div
                  key={line.key}
                  className="flex items-center justify-between rounded-lg border border-slate-800 p-3"
                >
                  <div>
                    <b className="text-white">{line.description}</b>
                    <div className="text-xs text-slate-400">{customerTypeLabels[line.customerType ?? "general"]} - {formatMoney(line.unitPriceMinor, settings.currency_code)} each</div>
                    <div className="mt-2 flex items-center gap-2">
                      <AdminButton
                        className="h-9 min-h-9 w-9 p-0"
                        variant="secondary"
                        disabled={line.quantity <= 1}
                        onClick={() =>
                          setLines((items) =>
                            items.map((item) =>
                              item.key === line.key
                                ? { ...item, quantity: item.quantity - 1 }
                                : item,
                            ),
                          )
                        }
                      >
                        −
                      </AdminButton>
                      <span className="min-w-8 text-center text-sm text-white">
                        {line.quantity}
                      </span>
                      <AdminButton
                        className="h-9 min-h-9 w-9 p-0"
                        variant="secondary"
                        disabled={Boolean(line.variantId && line.quantity >= (variants.find((variant) => variant.id === line.variantId)?.current_quantity ?? 0))}
                        onClick={() =>
                          setLines((items) =>
                            items.map((item) =>
                              item.key === line.key
                                ? { ...item, quantity: item.quantity + 1 }
                                : item,
                            ),
                          )
                        }
                      >
                        +
                      </AdminButton>
                      <span className="text-xs text-slate-500">
                        ×{" "}
                        {formatMoney(line.unitPriceMinor, settings.currency_code)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <b>{formatMoney(Math.round(line.quantity * line.unitPriceMinor), settings.currency_code)}</b>
                    <AdminButton
                      variant="ghost"
                      onClick={() =>
                        setLines((x) =>
                          x.filter((item) => item.key !== line.key),
                        )
                      }
                    >
                      Remove
                    </AdminButton>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          <div className="space-y-4">
            {!collectingMembershipFees ? <details>
              <summary className="cursor-pointer text-sm font-bold text-slate-300">
                Add a discount
              </summary>
              <div className="mt-3 max-w-xs">
                <AdminField label="Discount amount">
                  <AdminInput
                    type="number"
                    min="0"
                    step="0.01"
                    value={discount}
                    onChange={(e) => setDiscount(e.target.value)}
                  />
                </AdminField>
              </div>
            </details> : null}
            <AdminField label={usePhpApi && collectingMembershipFees ? "Fee amount before tax" : "Amount received"}>
              <AdminInput
                type="number"
                min="0"
                step="0.01"
                value={(!collectingMembershipFees || usePhpApi) && paymentTouched ? paymentAmount : minorToInput(
                  usePhpApi && collectingMembershipFees ? fullFeeTotals.subtotalMinor : receivedMinor, settings.currency_minor_unit)}
                readOnly={collectingMembershipFees && !usePhpApi}
                onChange={(e) => { setPaymentTouched(true); setPaymentAmount(e.target.value); }}
              />
            </AdminField>
            {receivedMinor < effectiveTotals.totalMinor ? (
              <AdminField label="Payment due date">
                <AdminBsDateInput value={dueDate} onChange={setDueDate} />
              </AdminField>
            ) : null}
            <AdminField label="How did they pay?">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {paymentMethods.map((method) => (
                  <button
                    key={method.value}
                    type="button"
                    onClick={() => setPaymentMethod(method.value)}
                    className={`min-h-12 rounded-lg border px-2 text-sm font-bold ${paymentMethod === method.value ? "border-amber-400 bg-amber-400/10 text-white" : "border-slate-800 text-slate-400"}`}
                  >
                    {method.label}
                  </button>
                ))}
              </div>
            </AdminField>
          </div>
          <details>
            <summary className="cursor-pointer text-sm font-bold text-slate-300">Add a note</summary>
            <div className="mt-3"><AdminField label="Notes"><AdminTextarea value={notes} onChange={(e) => setNotes(e.target.value)} /></AdminField></div>
          </details>
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 text-sm text-slate-300">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <b>{formatMoney(effectiveTotals.subtotalMinor, settings.currency_code)}</b>
            </div>
            {effectiveTotals.discountMinor > 0 ? <div className="flex justify-between">
              <span>Discount</span>
              <b>
                -{formatMoney(effectiveTotals.discountMinor, settings.currency_code)}
              </b>
            </div> : null}
            {settings.tax_enabled ? <div className="flex justify-between">
              <span>{settings.tax_label}</span>
              <b>{formatMoney(effectiveTotals.taxMinor, settings.currency_code)}</b>
            </div> : null}
            <div className="mt-2 flex justify-between border-t border-slate-700 pt-2 text-base text-white"><span>Total</span><b>{formatMoney(effectiveTotals.totalMinor, settings.currency_code)}</b></div>
            <div className="flex justify-between"><span>Received</span><b>{formatMoney(receivedMinor, settings.currency_code)}</b></div>
            <div className="flex justify-between"><span>Balance</span><b>{formatMoney(Math.max(0, effectiveTotals.totalMinor - receivedMinor), settings.currency_code)}</b></div>
          </div>
        </fieldset>
      </AdminDialog>
      <AdminDialog
        open={Boolean(successInvoice)}
        title="Bill created successfully"
        description={successInvoice?.invoice_number ? `Invoice ${successInvoice.invoice_number} is ready.` : "The invoice is ready."}
        onClose={() => setSuccessInvoice(null)}
        footer={<div className="flex justify-end gap-2"><AdminButton variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" />Print Bill</AdminButton><AdminButton variant="primary" onClick={() => setSuccessInvoice(null)}>Done</AdminButton></div>}
      >
        {successInvoice ? <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-5 text-center"><p className="text-sm text-emerald-200">Amount received</p><p className="mt-2 text-3xl font-black text-white">{formatMoney(successInvoice.paid_minor, settings.currency_code)}</p></div> : null}
      </AdminDialog>
      <AdminDrawer
        open={Boolean(detail)}
        size="2xl"
        title={detail?.invoice_number ?? "Invoice detail"}
        onClose={() => { receiptRequest.current += 1; setDetail(null); }}
        footer={
          detail ? (
            <div className="flex flex-wrap justify-end gap-2">
              <AdminButton variant="secondary" onClick={() => window.print()}>
                <Printer className="h-4 w-4" />
                Print bill
              </AdminButton>
              {billEmail.button(detail)}
              {detail.invoice_status === "issued" &&
                detail.balance_minor > 0 ? (
                <AdminButton
                  variant="primary"
                  disabled={!recoveryReady || Boolean(recoveredAttempt)}
                  onClick={() => { setBalanceError(""); setPaymentOpen(true); }}
                >
                  Record payment
                </AdminButton>
              ) : null}
              {detail.invoice_status === "issued" && (!usePhpApi || detail.php_product || detail.php_membership ||
                (detail.legacy_source && (!detail.member_ref || detailItems.length > 0) &&
                  detailItems.every((item) => item.item_type !== "membership"))) ? (
                <AdminButton
                  variant="danger"
                  onClick={() => setCancelOpen(true)}
                >
                  Cancel Bill
                </AdminButton>
              ) : null}
            </div>
          ) : undefined
        }
      >
        {detail ? (
          <div
            id="printable-invoice"
            className="invoice-print rounded-xl bg-white p-3 sm:p-6 text-slate-900"
          >
            <div className="flex flex-col sm:flex-row justify-between gap-6 border-b pb-5">
              <div className="flex gap-3">
                {settings.logo_url ? (
                  <img
                    src={settings.logo_url}
                    alt="Gym logo"
                    className="h-14 w-14 object-contain"
                  />
                ) : null}
                <div>
                  <h2 className="text-2xl font-black">{settings.gym_name}</h2>
                  <p className="text-sm">{settings.address}</p>
                  <p className="text-sm">
                    {settings.phone} · {settings.email}
                  </p>
                  {settings.pan_vat_number ? (
                    <p className="text-sm">
                      PAN/VAT: {settings.pan_vat_number}
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="text-right">
                <h3 className="text-xl font-black">INVOICE</h3>
                <p>{detail.invoice_number}</p>
                <p className="text-sm">{formatDisplayDate(detail.billing_date)}</p>
              </div>
            </div>
            <div className="my-5 flex justify-between">
              <div>
                <div className="text-xs uppercase text-slate-500">Bill to</div>
                <b>{detail.customer_name}</b>
                <p className="text-sm">{detail.customer_phone}</p>
                <p className="text-sm">{detail.customer_email}</p>
              </div>
              <div className="text-right">
                <AdminBadge tone={statusTone(detail.invoice_status)}>
                  {detail.invoice_status}
                </AdminBadge>
                <div className="mt-2">
                  <AdminBadge tone={statusTone(detail.payment_status)}>
                    {detail.payment_status.replaceAll("_", " ")}
                  </AdminBadge>
                </div>
              </div>
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-y text-left">
                  <th className="py-2">Item</th>
                  <th>Qty</th>
                  <th>Unit price</th>
                  <th className="text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {detailItems.map((item) => (
                  <tr key={item.id} className="border-b">
                    <td className="py-3">
                      {item.description}
                      <div className="text-xs text-slate-500">
                        {item.item_type === "product" ? customerTypeLabels[item.customer_type ?? "general"] : item.item_type.replaceAll("_", " ")}
                      </div>
                    </td>
                    <td>{item.quantity}</td>
                    <td>
                      {formatMoney(item.unit_price_minor, detail.currency_code)}
                    </td>
                    <td className="text-right">
                      {formatMoney(item.line_total_minor, detail.currency_code)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="ml-auto mt-5 max-w-xs space-y-1 text-sm">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <b>
                  {formatMoney(detail.subtotal_minor, detail.currency_code)}
                </b>
              </div>
              <div className="flex justify-between">
                <span>Discount</span>
                <b>
                  -{formatMoney(detail.discount_minor, detail.currency_code)}
                </b>
              </div>
              <div className="flex justify-between">
                <span>{detail.tax_enabled ? detail.tax_label : "Tax"}</span>
                <b>{formatMoney(detail.tax_minor, detail.currency_code)}</b>
              </div>
              <div className="flex justify-between border-t pt-2 text-lg">
                <span>Total</span>
                <b>{formatMoney(detail.total_minor, detail.currency_code)}</b>
              </div>
              <div className="flex justify-between">
                <span>Paid</span>
                <b>{formatMoney(detail.paid_minor, detail.currency_code)}</b>
              </div>
              <div className="flex justify-between">
                <span>Balance</span>
                <b>{formatMoney(detail.balance_minor, detail.currency_code)}</b>
              </div>
            </div>
            {detailPayments.length ? (
              <div className="mt-6">
                <h4 className="font-bold">Payments</h4>
                {detailPayments.map((payment) => (
                  <div
                    key={payment.id}
                    className="mt-2 flex justify-between border-b py-2 text-sm"
                  >
                    <span>
                      {formatDisplayDate(payment.payment_date)} ·{" "}
                      {payment.is_reversal ? "Reversal · " : ""}{payment.payment_method.replaceAll("_", " ")}
                    </span>
                    <b>
                      {formatMoney(payment.amount_minor, detail.currency_code)}
                    </b>
                  </div>
                ))}
              </div>
            ) : null}
            {detail.notes ? (
              <p className="mt-5 text-sm">Notes: {detail.notes}</p>
            ) : null}
            {detailFeeBalance !== null && <p className="mt-3 text-sm">
              Outstanding membership fees: <b>{formatMembershipFeeAmount(detailFeeBalance, detail.currency_code)}</b>
            </p>}
            {detail.invoice_status === "cancelled" ? (
              <p className="mt-5 rounded bg-red-50 p-3 text-sm text-red-800">
                Cancelled: {detail.cancellation_reason}
              </p>
            ) : null}
            <p className="mt-8 border-t pt-4 text-center text-sm">
              {settings.receipt_footer}
            </p>
          </div>
        ) : null}
      </AdminDrawer>
      {billEmail.dialog}
      <AdminDialog
        open={paymentOpen && !recoveredAttempt}
        title="Record payment"
        description={
          detail
            ? `Outstanding: ${formatMoney(detail.balance_minor, detail.currency_code)}`
            : undefined
        }
        onClose={() => { if (!saving && !balanceAttempt) setPaymentOpen(false); }}
        footer={
          <div className="flex gap-2">
            {balanceAttempt && !saving && <AdminButton onClick={async () => {
              if (!window.confirm("The payment may already be recorded. Abandon the retry and reload the receipt?")) return;
              if (!await closeAttempt("discard", balanceAttempt.key)) {
                setBalanceError("Could not discard this attempt. Check its status before entering another payment.");
                return;
              }
              setBalanceAttempt(null);
              setPaymentOpen(false);
              if (detail) void showDetail(detail);
              void load();
            }}>Abandon retry</AdminButton>}
            <AdminButton variant="primary" disabled={usePhpApi && saving} onClick={() => void recordPayment()}>
              {balanceAttempt && !saving ? "Retry payment" : "Save payment"}
            </AdminButton>
          </div>
        }
      >
        {balanceError && <AdminNotice tone="danger">{balanceError}</AdminNotice>}
        <fieldset className="space-y-4" disabled={usePhpApi && (saving || Boolean(balanceAttempt))}>
          <AdminField label="Amount">
            <AdminInput
              type="number"
              min="0.01"
              step="0.01"
              value={newPayment}
              onChange={(e) => setNewPayment(e.target.value)}
            />
          </AdminField>
          <AdminField label="Payment method">
            <AdminSelect<PaymentMethod>
              value={newPaymentMethod}
              onChange={(e) =>
                setNewPaymentMethod(e.target.value as PaymentMethod)
              }
              options={paymentMethods}
            />
          </AdminField>
        </fieldset>
      </AdminDialog>
      <AdminDialog
        open={cancelOpen}
        title={`Cancel bill ${detail?.invoice_number ?? ""}?`}
        description="Products sold on this bill will be returned to stock. The bill and payment history will remain saved."
        onClose={() => setCancelOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <AdminButton
              variant="secondary"
              onClick={() => setCancelOpen(false)}
            >
              Keep Bill
            </AdminButton>
            <AdminButton
              variant="danger"
              disabled={!cancellationReason.trim()}
              onClick={() => void cancelInvoice()}
            >
              Cancel Bill
            </AdminButton>
          </div>
        }
      >
        <AdminField label="Why is this bill being cancelled?">
          <AdminTextarea
            autoFocus
            rows={3}
            value={cancellationReason}
            onChange={(e) => setCancellationReason(e.target.value)}
            placeholder="Example: Customer returned the products"
          />
        </AdminField>
      </AdminDialog>
    </div>
  );
}
