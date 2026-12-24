import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import AdminSettings from "../pages/admin/AdminSettings";
import { defaultAdminSettings } from "../pages/admin/adminUtils";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("loads and saves operational settings through PHP and displays SMTP readiness", async () => {
  let settings = {
    ...defaultAdminSettings,
    gym_name: "Original gym",
    email: "gym@example.test",
  };
  let savedPayload: Record<string, unknown> | null = null;
  const request = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === "/api/auth/session") return Response.json({ csrfToken: "fixture-token" });
    if (path === "/api/admin/backups")
      return Response.json({
        configured: true,
        archives: [
          {
            name: "gym-20260515-120000-0123456789abcdef.zip",
            bytes: 200,
            createdAt: "2026-05-15T12:00:00Z",
          },
        ],
      });
    if (path === "/api/admin/settings/save") {
      expect(new Headers(options?.headers).get("X-CSRF-Token")).toBe("fixture-token");
      savedPayload = JSON.parse(String(options?.body));
      settings = { ...settings, ...savedPayload };
    } else if (path !== "/api/admin/settings") throw new Error(`Unexpected request: ${path}`);
    return Response.json({ settings, smtpConfigured: true });
  });
  vi.stubGlobal("fetch", request);
  const editor = render(
    <MemoryRouter>
      <AdminSettings />
    </MemoryRouter>,
  );
  fireEvent.change(await screen.findByDisplayValue("Original gym"), {
    target: { value: "Updated gym name" },
  });
  fireEvent.click(screen.getAllByRole("button", { name: "Save changes" })[0]);
  expect(await screen.findByText("Settings saved.")).toBeInTheDocument();
  // Exact payload contract with AdminSettings::validated(): no `id` or other
  // unknown keys, integer fields as numbers, flags as booleans.
  expect(savedPayload).not.toBeNull();
  expect(Object.keys(savedPayload ?? {}).sort()).toEqual(
    [
      "absent_after_days",
      "address",
      "allow_negative_stock",
      "attendance_holiday_lock",
      "currency_code",
      "currency_minor_unit",
      "date_display_preference",
      "default_membership_type",
      "email",
      "expiry_warning_days",
      "gym_name",
      "invoice_prefix",
      "logo_url",
      "operating_hours",
      "pan_vat_number",
      "phone",
      "receipt_footer",
      "tax_enabled",
      "tax_label",
      "tax_rate_basis_points",
      "weekly_closing_day",
    ].sort(),
  );
  for (const field of ["weekly_closing_day", "expiry_warning_days", "absent_after_days", "currency_minor_unit", "tax_rate_basis_points"])
    expect(Number.isInteger(savedPayload?.[field])).toBe(true);
  for (const field of ["attendance_holiday_lock", "tax_enabled", "allow_negative_stock"])
    expect(typeof savedPayload?.[field]).toBe("boolean");
  fireEvent.click(screen.getByRole("tab", { name: /Backup & data/ }));
  expect(screen.getByText("Invoice email (SMTP)")).toBeInTheDocument();
  expect(screen.getByText("Configured")).toBeInTheDocument();
  expect(await screen.findByRole("link", { name: "Download archive" })).toHaveAttribute(
    "href",
    "/api/admin/backups/download?file=gym-20260515-120000-0123456789abcdef.zip",
  );
  editor.unmount();
  render(
    <MemoryRouter>
      <AdminSettings />
    </MemoryRouter>,
  );
  expect(await screen.findByDisplayValue("Updated gym name")).toBeInTheDocument();
});

it("tabs preserve edits across sections and billing fields save", async () => {
  let settings = { ...defaultAdminSettings, gym_name: "Original gym", email: "gym@example.test" };
  let savedPayload: Record<string, unknown> | null = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options?: RequestInit) => {
      if (path === "/api/auth/session") return Response.json({ csrfToken: "fixture-token" });
      if (path === "/api/admin/backups") return Response.json({ configured: false, archives: [] });
      if (path === "/api/admin/settings/save") {
        savedPayload = JSON.parse(String(options?.body));
        settings = { ...settings, ...savedPayload };
      } else if (path !== "/api/admin/settings") throw new Error(`Unexpected request: ${path}`);
      return Response.json({ settings, smtpConfigured: false, memberWebhookConfigured: false });
    }),
  );
  render(
    <MemoryRouter>
      <AdminSettings />
    </MemoryRouter>,
  );
  // Profile tab is first; billing fields are not shown yet.
  fireEvent.change(await screen.findByDisplayValue("Original gym"), { target: { value: "Edited gym" } });
  expect(screen.queryByLabelText(/Cash Bill Number/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: /Billing/ }));
  fireEvent.change(screen.getByLabelText(/Cash Bill Number/), { target: { value: "1500" } });
  fireEvent.change(screen.getByLabelText(/Mobile Banking Bill Number/), { target: { value: "5" } });
  // Edit in profile survived the tab switch.
  fireEvent.click(screen.getByRole("tab", { name: /Gym profile/ }));
  expect(screen.getByDisplayValue("Edited gym")).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("button", { name: "Save changes" })[0]);
  expect(await screen.findByText("Settings saved.")).toBeInTheDocument();
  expect(savedPayload?.gym_name).toBe("Edited gym");
  expect(savedPayload?.cash_bill_number).toBe(1500);
  expect(savedPayload?.mobile_banking_bill_number).toBe(5);
});

it("validation error jumps to the tab containing the error", async () => {
  const settings = { ...defaultAdminSettings, gym_name: "Original gym", email: "gym@example.test" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path === "/api/auth/session") return Response.json({ csrfToken: "fixture-token" });
      if (path === "/api/admin/backups") return Response.json({ configured: false, archives: [] });
      if (path !== "/api/admin/settings") throw new Error(`Unexpected request: ${path}`);
      return Response.json({ settings, smtpConfigured: false, memberWebhookConfigured: false });
    }),
  );
  render(
    <MemoryRouter>
      <AdminSettings />
    </MemoryRouter>,
  );
  fireEvent.change(await screen.findByDisplayValue("Original gym"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("tab", { name: /Billing/ }));
  fireEvent.click(screen.getAllByRole("button", { name: "Save changes" })[0]);
  expect(await screen.findByText("Gym name is required.")).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: /Gym profile/ })).toHaveAttribute("aria-selected", "true");
});
