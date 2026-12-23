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
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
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
