import { Link } from "react-router-dom";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Save, UploadCloud } from "lucide-react";
import { phpGet, phpPost } from "@src/Client/phpApi";
import {
  AdminBadge,
  AdminButton,
  AdminCard,
  AdminField,
  AdminInput,
  AdminNotice,
  AdminPageHeader,
  AdminSectionTitle,
  AdminSelect,
  AdminTextarea,
} from "@src/components/admin/AdminUI";
import type { AdminSettings as AdminSettingsType, MembershipType } from "./adminTypes";
import { defaultAdminSettings, WEEKDAYS } from "./adminUtils";
import { membershipTypes } from "./adminTypes";
import PhpBackupPanel from "./PhpBackupPanel";
import PhpMfaPanel from "./PhpMfaPanel";
type SettingsErrors = Partial<Record<keyof AdminSettingsType, string>>;
type PhpSettings = {
  settings: AdminSettingsType;
  smtpConfigured: boolean;
  memberWebhookConfigured: boolean;
};
const membershipOptions = membershipTypes.map((value) => ({
  value,
  label: value.charAt(0).toUpperCase() + value.slice(1),
}));
const warningOptions = [
  { value: 7, label: "7 days" },
  { value: 15, label: "15 days" },
  { value: 30, label: "30 days" },
];
const dayOptions = WEEKDAYS.map((label, value) => ({ value, label }));
type SettingsTab = "profile" | "billing" | "membership" | "attendance" | "security" | "backup";
const TABS: { id: SettingsTab; label: string; fields: (keyof AdminSettingsType)[] }[] = [
  { id: "profile", label: "Gym profile", fields: ["gym_name", "logo_url", "phone", "email", "address", "operating_hours"] },
  {
    id: "billing",
    label: "Billing",
    fields: [
      "invoice_prefix",
      "cash_bill_number",
      "mobile_banking_bill_number",
      "currency_code",
      "currency_minor_unit",
      "tax_enabled",
      "tax_label",
      "tax_rate_basis_points",
      "pan_vat_number",
      "receipt_footer",
      "allow_negative_stock",
    ],
  },
  { id: "membership", label: "Membership", fields: ["default_membership_type", "expiry_warning_days", "date_display_preference"] },
  { id: "attendance", label: "Attendance", fields: ["weekly_closing_day", "absent_after_days", "attendance_holiday_lock"] },
  { id: "security", label: "Security", fields: [] },
  { id: "backup", label: "Backup & data", fields: [] },
];
function tabForField(field: keyof AdminSettingsType): SettingsTab {
  return TABS.find((tab) => tab.fields.includes(field))?.id ?? "profile";
}
function validateSettings(form: AdminSettingsType) {
  const errors: SettingsErrors = {};
  if (!form.gym_name.trim()) errors.gym_name = "Gym name is required.";
  if (!form.phone.trim()) errors.phone = "Phone is required.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) errors.email = "Enter a valid email.";
  if (!form.address.trim()) errors.address = "Address is required.";
  if (!form.operating_hours.trim()) errors.operating_hours = "Operating hours are required.";
  if (form.weekly_closing_day < 0 || form.weekly_closing_day > 6) errors.weekly_closing_day = "Select a valid weekly closing day.";
  if (![7, 15, 30].includes(form.expiry_warning_days)) errors.expiry_warning_days = "Choose 7, 15 or 30 days.";
  if (form.absent_after_days < 1 || form.absent_after_days > 60) errors.absent_after_days = "Use a value between 1 and 60 days.";
  if (!/^[A-Z0-9-]{1,12}$/.test(form.invoice_prefix)) errors.invoice_prefix = "Use 1-12 uppercase letters, numbers or hyphens.";
  if (!/^[A-Z]{3}$/.test(form.currency_code)) errors.currency_code = "Use a three-letter currency code.";
  if (form.tax_rate_basis_points < 0 || form.tax_rate_basis_points > 10000) errors.tax_rate_basis_points = "Tax rate must be between 0% and 100%.";
  if (!Number.isSafeInteger(form.cash_bill_number) || form.cash_bill_number < 1 || form.cash_bill_number >= Number.MAX_SAFE_INTEGER)
    errors.cash_bill_number = "Enter a positive whole number.";
  if (
    !Number.isSafeInteger(form.mobile_banking_bill_number) ||
    form.mobile_banking_bill_number < 1 ||
    form.mobile_banking_bill_number >= Number.MAX_SAFE_INTEGER
  )
    errors.mobile_banking_bill_number = "Enter a positive whole number.";
  return errors;
}
function hasErrors(errors: SettingsErrors) {
  return Object.values(errors).some(Boolean);
}
export default function AdminSettings() {
  const [form, setForm] = useState<AdminSettingsType>(defaultAdminSettings);
  const [saved, setSaved] = useState<AdminSettingsType>(defaultAdminSettings);
  const [errors, setErrors] = useState<SettingsErrors>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [loadWarning, setLoadWarning] = useState("");
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [memberWebhookConfigured, setMemberWebhookConfigured] = useState(false);
  const [activeTab, setActiveTab] = useState<SettingsTab>("profile");
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    let alive = true;
    void phpGet<PhpSettings>("/admin/settings")
      .then(({ settings, smtpConfigured: ready, memberWebhookConfigured: webhook }) => {
        if (!alive) return;
        const next = {
          ...defaultAdminSettings,
          ...settings,
          cash_bill_number: settings.cash_bill_number ?? settings.invoice_start_number ?? 1,
          mobile_banking_bill_number: settings.mobile_banking_bill_number ?? settings.cash_bill_number ?? settings.invoice_start_number ?? 1,
        };
        setForm(next);
        setSaved(next);
        setSmtpConfigured(ready);
        setMemberWebhookConfigured(webhook);
      })
      .catch((issue: Error) => {
        if (alive) setLoadWarning(issue.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);
  const isDirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(saved), [form, saved]);
  const tabIsDirty = (tab: (typeof TABS)[number]) => tab.fields.some((field) => JSON.stringify(form[field]) !== JSON.stringify(saved[field]));
  const tabHasError = (tab: (typeof TABS)[number]) => tab.fields.some((field) => errors[field]);
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % TABS.length;
    if (event.key === "ArrowLeft") nextIndex = (index - 1 + TABS.length) % TABS.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    setActiveTab(TABS[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  };
  const update = <K extends keyof AdminSettingsType>(key: K, value: AdminSettingsType[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };
  const save = async () => {
    const nextErrors = validateSettings(form);
    setErrors(nextErrors);
    setMessage("");
    if (hasErrors(nextErrors)) {
      const firstError = (Object.keys(nextErrors) as (keyof AdminSettingsType)[]).find((key) => nextErrors[key]);
      if (firstError) setActiveTab(tabForField(firstError));
      setMessage("Please fix the highlighted settings before saving.");
      return;
    }
    if (form.weekly_closing_day !== saved.weekly_closing_day) {
      const confirmed = window.confirm("Changing the weekly closing day affects attendance availability. Save this change?");
      if (!confirmed) return;
    }
    setSaving(true);
    const payload = {
      gym_name: form.gym_name.trim(),
      logo_url: form.logo_url?.trim() || null,
      phone: form.phone.trim(),
      email: form.email.trim(),
      address: form.address.trim(),
      operating_hours: form.operating_hours.trim(),
      weekly_closing_day: form.weekly_closing_day,
      expiry_warning_days: form.expiry_warning_days,
      absent_after_days: form.absent_after_days,
      default_membership_type: form.default_membership_type,
      date_display_preference: "bs",
      attendance_holiday_lock: form.attendance_holiday_lock,
      invoice_prefix: form.invoice_prefix.trim().toUpperCase(),
      ...(form.cash_bill_number !== saved.cash_bill_number ? { invoice_start_number: form.cash_bill_number } : {}),
      ...{
        ...(form.cash_bill_number !== saved.cash_bill_number ? { cash_bill_number: form.cash_bill_number } : {}),
        ...(form.mobile_banking_bill_number !== saved.mobile_banking_bill_number ? { mobile_banking_bill_number: form.mobile_banking_bill_number } : {}),
      },
      ...{},
      currency_code: form.currency_code.trim().toUpperCase(),
      currency_minor_unit: form.currency_minor_unit,
      tax_enabled: form.tax_enabled,
      tax_label: form.tax_label.trim() || "Tax",
      tax_rate_basis_points: form.tax_rate_basis_points,
      pan_vat_number: form.pan_vat_number?.trim() || null,
      receipt_footer: form.receipt_footer.trim(),
      allow_negative_stock: form.allow_negative_stock,
    };
    try {
      const data = await phpPost<PhpSettings>("/admin/settings/save", payload).then((response) => {
        setSmtpConfigured(response.smtpConfigured);
        setMemberWebhookConfigured(response.memberWebhookConfigured);
        return response.settings;
      });
      const next = {
        ...defaultAdminSettings,
        ...data,
        cash_bill_number: data.cash_bill_number ?? data.invoice_start_number ?? form.cash_bill_number,
        mobile_banking_bill_number: data.mobile_banking_bill_number ?? form.mobile_banking_bill_number,
      };
      setForm(next);
      setSaved(next);
      setMessage("Settings saved.");
    } catch (issue) {
      setMessage(issue instanceof Error ? issue.message : "Could not save settings.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-6">
      <AdminPageHeader
        eyebrow="Admin settings"
        title="Single-gym settings"
        description="Operational settings that affect this A&A Health Club admin workspace. Sensitive server keys are never shown here."
        actions={
          <AdminButton type="button" variant="primary" onClick={save} disabled={saving || loading || !isDirty || Boolean(loadWarning)}>
            <Save className="h-4 w-4" />
            {saving ? "Saving..." : "Save changes"}
          </AdminButton>
        }
      />

      {loadWarning ? <AdminNotice tone="warning">{loadWarning}</AdminNotice> : null}
      {message ? <AdminNotice tone={message === "Settings saved." ? "success" : "danger"}>{message}</AdminNotice> : null}
      {isDirty ? <AdminNotice tone="warning">You have unsaved settings changes.</AdminNotice> : null}

      <div role="tablist" aria-label="Settings sections" className="flex gap-2 overflow-x-auto pb-1">
        {TABS.map((tab, index) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`settings-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`settings-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
              className={`flex shrink-0 items-center gap-2 rounded-full border px-4 py-2 text-sm font-semibold transition ${
                selected
                  ? "border-amber-300 bg-amber-300 text-slate-950"
                  : "border-slate-700 bg-slate-900/60 text-slate-300 hover:border-slate-500 hover:text-white"
              }`}
            >
              {tab.label}
              {tabHasError(tab) ? <span aria-label="has errors" className="h-2 w-2 rounded-full bg-red-400" /> : null}
              {!tabHasError(tab) && tabIsDirty(tab) ? <span aria-label="unsaved changes" className="h-2 w-2 rounded-full bg-amber-400" /> : null}
            </button>
          );
        })}
      </div>

      {activeTab === "profile" ? (
        <div role="tabpanel" id="settings-panel-profile" aria-labelledby="settings-tab-profile" className="space-y-6">
        <AdminCard>
                    <AdminSectionTitle title="Gym profile" description="Public identity and front-desk contact information for this gym." />
                    <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
                      <AdminField label="Gym name" error={errors.gym_name}>
                        <AdminInput value={form.gym_name} onChange={(event) => update("gym_name", event.target.value)} />
                      </AdminField>
                      <AdminField label="Logo URL" hint="Optional. Existing local assets are not changed.">
                        <AdminInput value={form.logo_url ?? ""} onChange={(event) => update("logo_url", event.target.value)} placeholder="https://..." />
                      </AdminField>
                      <AdminField label="Phone" error={errors.phone}>
                        <AdminInput value={form.phone} onChange={(event) => update("phone", event.target.value)} />
                      </AdminField>
                      <AdminField label="Email" error={errors.email}>
                        <AdminInput value={form.email} onChange={(event) => update("email", event.target.value)} />
                      </AdminField>
                      <AdminField label="Address" error={errors.address}>
                        <AdminTextarea rows={3} value={form.address} onChange={(event) => update("address", event.target.value)} />
                      </AdminField>
                      <AdminField label="Operating hours" error={errors.operating_hours}>
                        <AdminTextarea rows={3} value={form.operating_hours} onChange={(event) => update("operating_hours", event.target.value)} />
                      </AdminField>
                    </div>
                  </AdminCard>
        <div className="flex justify-end">
          <AdminButton type="button" variant="primary" onClick={save} disabled={saving || loading || !isDirty || Boolean(loadWarning)}>
            <Save className="h-4 w-4" />
            {saving ? "Saving..." : "Save changes"}
          </AdminButton>
        </div>
        </div>
      ) : null}

      {activeTab === "billing" ? (
        <div role="tabpanel" id="settings-panel-billing" aria-labelledby="settings-tab-billing" className="space-y-6">
        <AdminCard>
                    <AdminSectionTitle title="Billing and inventory" description="Currency, tax, invoice numbering and stock safeguards." />
                    <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
                      {false}
                      <AdminField label="Invoice prefix" error={errors.invoice_prefix}>
                        <AdminInput value={form.invoice_prefix} onChange={(event) => update("invoice_prefix", event.target.value.toUpperCase())} />
                      </AdminField>
                      <AdminField label="Currency code" error={errors.currency_code}>
                        <AdminInput maxLength={3} value={form.currency_code} onChange={(event) => update("currency_code", event.target.value.toUpperCase())} />
                      </AdminField>
                      <AdminField label="Tax behavior">
                        <AdminSelect
                          options={[
                            { value: "false", label: "Tax disabled" },
                            { value: "true", label: "Tax enabled" },
                          ]}
                          value={String(form.tax_enabled)}
                          onChange={(event) => update("tax_enabled", event.target.value === "true")}
                        />
                      </AdminField>
                      <AdminField label="Tax label">
                        <AdminInput value={form.tax_label} onChange={(event) => update("tax_label", event.target.value)} />
                      </AdminField>
                      <AdminField label="Tax rate (%)" error={errors.tax_rate_basis_points}>
                        <AdminInput
                          type="number"
                          min={0}
                          max={100}
                          step="0.01"
                          value={form.tax_rate_basis_points / 100}
                          onChange={(event) => update("tax_rate_basis_points", Math.round(Number(event.target.value) * 100))}
                        />
                      </AdminField>
                      <AdminField label="PAN / VAT number">
                        <AdminInput value={form.pan_vat_number ?? ""} onChange={(event) => update("pan_vat_number", event.target.value)} />
                      </AdminField>
                      <AdminField label="Cash Bill Number" error={errors.cash_bill_number} hint="Next bill number for cash payments.">
                        <AdminInput
                          type="number"
                          min={1}
                          max={Number.MAX_SAFE_INTEGER - 1}
                          step={1}
                          value={form.cash_bill_number}
                          onChange={(event) => update("cash_bill_number", Number(event.target.value))}
                        />
                      </AdminField>
                      <AdminField label="Mobile Banking Bill Number" error={errors.mobile_banking_bill_number} hint="Next bill number for mobile banking payments.">
                        <AdminInput
                          type="number"
                          min={1}
                          max={Number.MAX_SAFE_INTEGER - 1}
                          step={1}
                          value={form.mobile_banking_bill_number}
                          onChange={(event) => update("mobile_banking_bill_number", Number(event.target.value))}
                        />
                      </AdminField>
                      <AdminField label="Receipt footer">
                        <AdminTextarea value={form.receipt_footer} onChange={(event) => update("receipt_footer", event.target.value)} />
                      </AdminField>
                      <AdminField label="Negative inventory">
                        <AdminSelect
                          options={[
                            { value: "false", label: "Prevent negative stock" },
                            { value: "true", label: "Allow negative stock" },
                          ]}
                          value={String(form.allow_negative_stock)}
                          onChange={(event) => update("allow_negative_stock", event.target.value === "true")}
                        />
                      </AdminField>
                    </div>
                  </AdminCard>
        <div className="flex justify-end">
          <AdminButton type="button" variant="primary" onClick={save} disabled={saving || loading || !isDirty || Boolean(loadWarning)}>
            <Save className="h-4 w-4" />
            {saving ? "Saving..." : "Save changes"}
          </AdminButton>
        </div>
        </div>
      ) : null}

      {activeTab === "membership" ? (
        <div role="tabpanel" id="settings-panel-membership" aria-labelledby="settings-tab-membership" className="space-y-6">
        <AdminCard>
                    <AdminSectionTitle title="Membership defaults" description="Used by dashboard warnings and member creation defaults." />
                    <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
                      <AdminField label="Default membership type">
                        <AdminSelect<MembershipType>
                          options={membershipOptions}
                          value={form.default_membership_type}
                          onChange={(event) => update("default_membership_type", event.target.value as MembershipType)}
                        />
                      </AdminField>
                      <AdminField label="Expiry warning" error={errors.expiry_warning_days}>
                        <AdminSelect<number>
                          options={warningOptions}
                          value={form.expiry_warning_days}
                          onChange={(event) => update("expiry_warning_days", Number(event.target.value))}
                        />
                      </AdminField>
                      <AdminField label="Date system" hint="All dates and calendars throughout admin use Bikram Sambat.">
                        <AdminInput value="Nepali calendar (BS)" readOnly />
                      </AdminField>
                    </div>
                  </AdminCard>
        <div className="flex justify-end">
          <AdminButton type="button" variant="primary" onClick={save} disabled={saving || loading || !isDirty || Boolean(loadWarning)}>
            <Save className="h-4 w-4" />
            {saving ? "Saving..." : "Save changes"}
          </AdminButton>
        </div>
        </div>
      ) : null}

      {activeTab === "attendance" ? (
        <div role="tabpanel" id="settings-panel-attendance" aria-labelledby="settings-tab-attendance" className="space-y-6">
        <AdminCard>
                    <AdminSectionTitle title="Attendance behavior" description="Controls off-day and absence logic in dashboard and attendance views." />
                    <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
                      <AdminField label="Weekly closing day" error={errors.weekly_closing_day}>
                        <AdminSelect<number>
                          options={dayOptions}
                          value={form.weekly_closing_day}
                          onChange={(event) => update("weekly_closing_day", Number(event.target.value))}
                        />
                      </AdminField>
                      <AdminField label="Absent after days" error={errors.absent_after_days} hint="Dashboard flags active members below this period.">
                        <AdminInput
                          type="number"
                          min={1}
                          max={60}
                          value={form.absent_after_days}
                          onChange={(event) => update("absent_after_days", Number(event.target.value))}
                        />
                      </AdminField>
                      <AdminField label="Holiday attendance lock">
                        <AdminSelect
                          options={[
                            { value: "true", label: "Disable attendance on holidays" },
                            { value: "false", label: "Allow attendance on holidays" },
                          ]}
                          value={String(form.attendance_holiday_lock)}
                          onChange={(event) => update("attendance_holiday_lock", event.target.value === "true")}
                        />
                      </AdminField>
                    </div>
                  </AdminCard>
        <div className="flex justify-end">
          <AdminButton type="button" variant="primary" onClick={save} disabled={saving || loading || !isDirty || Boolean(loadWarning)}>
            <Save className="h-4 w-4" />
            {saving ? "Saving..." : "Save changes"}
          </AdminButton>
        </div>
        </div>
      ) : null}

      {activeTab === "security" ? (
        <div role="tabpanel" id="settings-panel-security" aria-labelledby="settings-tab-security" className="space-y-6">
          <PhpMfaPanel />
          <AdminCard>
            <AdminSectionTitle title="Admin account" />
            <div className="mt-5 rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-sm text-slate-400">
              Access uses PHP sessions and MariaDB staff roles. Manage accounts and passwords with the server-side account command. If you
              lose your authenticator and recovery codes, an operator can run the account command with mfa-reset to turn two-factor
              authentication off.
            </div>
          </AdminCard>
        </div>
      ) : null}

      {activeTab === "backup" ? (
        <div role="tabpanel" id="settings-panel-backup" aria-labelledby="settings-tab-backup" className="space-y-6">
          {<PhpBackupPanel />}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
            <AdminCard>
                          <AdminSectionTitle title="Notification status" />
                          <div className="mt-5 flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                            <span className="text-sm text-slate-300">Invoice email (SMTP)</span>
                            <AdminBadge tone={smtpConfigured ? "success" : "muted"}>{smtpConfigured ? "Configured" : "Not configured"}</AdminBadge>
                          </div>
                          <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                            <span className="text-sm text-slate-300">Member webhook</span>
                            <AdminBadge tone={memberWebhookConfigured ? "success" : "muted"}>{memberWebhookConfigured ? "Configured" : "Not configured"}</AdminBadge>
                          </div>
                        </AdminCard>
            <AdminCard>
                        <AdminSectionTitle title="Admin account and security" />
                        <div className="mt-5 space-y-3 text-sm text-slate-400">
                          {
                            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                              Access uses PHP sessions and MariaDB staff roles. Manage accounts with the server-side account command.
                            </div>
                          }
                        </div>
                      </AdminCard>
            <AdminCard>
                        <AdminSectionTitle title="Data import" />
                        <div className="mt-5 space-y-3 text-sm text-slate-400">
                          <div className="flex items-start gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                            <UploadCloud className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                            CSV member import remains available from the Members page and uses the existing template.
                          </div>
                          <Link to="/admin/legacy-import" className="inline-block font-semibold text-amber-300 underline">
                            Open Legacy SQL Import
                          </Link>
                        </div>
                      </AdminCard>
          </div>
        </div>
      ) : null}
    </div>
  );
}
