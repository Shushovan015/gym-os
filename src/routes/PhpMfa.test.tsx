import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import AdminLogin from "../pages/admin/AdminLogin";
import AdminSettings from "../pages/admin/AdminSettings";
import { defaultAdminSettings } from "../pages/admin/adminUtils";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("login asks for an authentication code when MFA is enabled", async () => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options?: RequestInit) => {
      calls.push(path);
      if (path === "/api/auth/session") return Response.json({ user: null, csrfToken: "fixture-token" });
      if (path === "/api/auth/login") {
        expect(JSON.parse(String(options?.body))).toEqual({ email: "admin@example.test", password: "correct-password" });
        return Response.json({ user: null, mfaRequired: true, csrfToken: "fixture-token" });
      }
      if (path === "/api/auth/mfa") {
        expect(JSON.parse(String(options?.body))).toEqual({ code: "123456", trustDevice: true });
        return Response.json({
          user: { id: "admin-id", email: "admin@example.test", role: "admin" },
          mfaRequired: false,
          csrfToken: "fixture-token",
        });
      }
      throw new Error(`Unexpected request: ${path}`);
    }),
  );
  render(
    <MemoryRouter>
      <AdminLogin />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "admin@example.test" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

  const codeInput = await screen.findByLabelText("Authentication code");
  expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
  const trustCheckbox = screen.getByRole("checkbox", { name: /Trust this browser for 30 days/ });
  expect(trustCheckbox).not.toBeChecked();
  fireEvent.click(trustCheckbox);
  fireEvent.change(codeInput, { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  expect(await screen.findByText("Logging in...")).toBeInTheDocument();
  expect(calls).toContain("/api/auth/mfa");
});

it("settings security tab enrols MFA and shows recovery codes once", async () => {
  let enabled = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options?: RequestInit) => {
      if (path === "/api/auth/session") return Response.json({ csrfToken: "fixture-token" });
      if (path === "/api/admin/settings")
        return Response.json({
          settings: { ...defaultAdminSettings, gym_name: "Original gym", email: "gym@example.test" },
          smtpConfigured: false,
          memberWebhookConfigured: false,
        });
      if (path === "/api/auth/mfa/status")
        return Response.json({ enabled, recoveryCodesRemaining: enabled ? 10 : 0 });
      if (path === "/api/auth/mfa/trusted-devices") return Response.json({ devices: [] });
      if (path === "/api/auth/mfa/enrol") {
        expect(JSON.parse(String(options?.body))).toEqual({});
        return Response.json({
          secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
          otpauthUrl: "otpauth://totp/A%26A%20Health%20Club:admin%40example.test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
        });
      }
      if (path === "/api/auth/mfa/confirm") {
        expect(JSON.parse(String(options?.body))).toEqual({ code: "287082", password: "correct-password" });
        enabled = true;
        return Response.json({ enabled: true, recoveryCodes: ["ABCD-EFGH-IJKL-MNOP", "QRST-UVWX-YZ23-4567"] });
      }
      throw new Error(`Unexpected request: ${path}`);
    }),
  );
  render(
    <MemoryRouter>
      <AdminSettings />
    </MemoryRouter>,
  );
  await screen.findByDisplayValue("Original gym");
  fireEvent.click(screen.getByRole("tab", { name: /Security/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Set up two-factor authentication" }));

  expect(await screen.findByText(/GEZD GNBV GY3T QOJQ/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "open in authenticator app" })).toHaveAttribute(
    "href",
    expect.stringContaining("otpauth://totp/"),
  );
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "correct-password" } });
  fireEvent.change(screen.getByLabelText("Authentication code"), { target: { value: "287082" } });
  fireEvent.click(screen.getByRole("button", { name: "Turn on two-factor authentication" }));

  expect(await screen.findByText("ABCD-EFGH-IJKL-MNOP")).toBeInTheDocument();
  expect(screen.getByText(/shown only once/)).toBeInTheDocument();
  expect(await screen.findByText(/10 recovery codes remaining/)).toBeInTheDocument();
  expect(screen.getByText(/No trusted browsers yet/)).toBeInTheDocument();
});

it("settings security tab lists trusted browsers and can revoke them", async () => {
  let devices = [
    {
      id: 7,
      label: "Chrome on Windows",
      createdAt: "2026-12-24 08:00:00",
      lastUsedAt: "2026-12-24 09:00:00",
      expiresAt: "2027-01-23 09:00:00",
      current: true,
    },
    {
      id: 8,
      label: "Safari on iPhone",
      createdAt: "2026-12-20 08:00:00",
      lastUsedAt: "2026-12-21 09:00:00",
      expiresAt: "2027-01-20 09:00:00",
      current: false,
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options?: RequestInit) => {
      if (path === "/api/auth/session") return Response.json({ csrfToken: "fixture-token" });
      if (path === "/api/admin/settings")
        return Response.json({
          settings: { ...defaultAdminSettings, gym_name: "Original gym", email: "gym@example.test" },
          smtpConfigured: false,
          memberWebhookConfigured: false,
        });
      if (path === "/api/auth/mfa/status") return Response.json({ enabled: true, recoveryCodesRemaining: 9 });
      if (path === "/api/auth/mfa/trusted-devices") return Response.json({ devices });
      if (path === "/api/auth/mfa/trusted-devices/revoke") {
        expect(JSON.parse(String(options?.body))).toEqual({ id: 8 });
        devices = devices.filter((device) => device.id !== 8);
        return Response.json({ devices });
      }
      if (path === "/api/auth/mfa/trusted-devices/revoke-all") {
        expect(JSON.parse(String(options?.body))).toEqual({});
        devices = [];
        return Response.json({ devices });
      }
      throw new Error(`Unexpected request: ${path}`);
    }),
  );
  render(
    <MemoryRouter>
      <AdminSettings />
    </MemoryRouter>,
  );
  await screen.findByDisplayValue("Original gym");
  fireEvent.click(screen.getByRole("tab", { name: /Security/ }));

  expect(await screen.findByText("Chrome on Windows")).toBeInTheDocument();
  expect(screen.getByText("This browser")).toBeInTheDocument();
  expect(screen.getByText("Safari on iPhone")).toBeInTheDocument();

  const removeButtons = screen.getAllByRole("button", { name: "Remove" });
  fireEvent.click(removeButtons[1]);
  expect(await screen.findByText(/Trusted browser removed: Safari on iPhone/)).toBeInTheDocument();
  expect(screen.queryByText("Safari on iPhone")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Remove all" }));
  expect(await screen.findByText(/All trusted browsers removed/)).toBeInTheDocument();
  expect(screen.getByText(/No trusted browsers yet/)).toBeInTheDocument();
});
