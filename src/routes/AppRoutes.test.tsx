import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppRoutes from "./AppRoutes";

const auth = vi.hoisted(() => ({ session: vi.fn() }));

vi.mock("@src/Client/phpApi", () => ({ phpSession: auth.session }));
vi.mock("@src/components/motion/RouteTransition", () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../pages/admin/AdminLogin", () => ({
  default: () => <h1>Admin login</h1>,
}));
vi.mock("../pages/admin/AdminPricing", () => ({
  default: () => <h1>Pricing editor</h1>,
}));
vi.mock("../pages/admin/AdminDashboard", () => ({
  default: () => <h1>Operations dashboard</h1>,
}));
vi.mock("../pages/admin/AdminLayout", async () => {
  const { Outlet } = await import("react-router-dom");
  return { default: () => <Outlet /> };
});

function CurrentLocation() {
  const { pathname, search, hash } = useLocation();
  return (
    <output>
      {pathname}
      {search}
      {hash}
    </output>
  );
}

function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
      <CurrentLocation />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  auth.session.mockReset();
});
afterEach(cleanup);

describe("private workspaces", () => {
  it.each(["/admin", "/studio/pricing"])("requires a session for %s", async (path) => {
    auth.session.mockResolvedValue({ user: null, csrfToken: "" });
    open(path);
    expect(await screen.findByRole("heading", { name: "Admin login" })).toBeInTheDocument();
  });

  it("rejects a signed-in non-administrator", async () => {
    auth.session.mockResolvedValue({
      user: { id: "user", email: "user@example.test", role: "viewer" },
      csrfToken: "csrf",
    });
    open("/studio");
    expect(await screen.findByRole("heading", { name: "Admin login" })).toBeInTheDocument();
  });

  it("opens the Studio editor from an old bookmark and preserves its query and hash", async () => {
    auth.session.mockResolvedValue({
      user: { id: "admin", email: "admin@example.test", role: "admin" },
      csrfToken: "csrf",
    });
    open("/admin/pricing?plan=monthly#plans");
    expect(await screen.findByRole("heading", { name: "Pricing editor" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Website Studio navigation" })).toBeInTheDocument();
    expect(screen.getByText("/studio/pricing?plan=monthly#plans")).toBeInTheDocument();
  });
});
