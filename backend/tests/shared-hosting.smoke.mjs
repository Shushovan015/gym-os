import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";

const origin = process.env.GYM_SMOKE_ORIGIN ?? "";
const browserPath = process.env.GYM_SMOKE_BROWSER ?? "";
const email = process.env.GYM_SMOKE_ADMIN_EMAIL ?? "";
const password = process.env.GYM_SMOKE_ADMIN_PASSWORD ?? "";

async function eventually(check, description) {
  for (let i = 0; i < 100; i++) {
    try {
      const result = await check();
      if (result) return result;
    } catch { /* A navigation can briefly replace the browser execution context. */ }
    await setTimeout(150);
  }
  throw new Error(description);
}

test("loads the Apache PHP package in Chromium with non-local network requests blocked", { timeout: 240000 }, async (t) => {
  assert.match(origin, /^https:\/\/(localhost|127\.0\.0\.1):\d+$/);
  assert.ok(browserPath && email.endsWith("@example.test") && password.length > 15);
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const profile = mkdtempSync(join(tmpdir(), "gym-browser-rehearsal-"));
  const browser = spawn(browserPath, [
    "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--ignore-certificate-errors", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank",
  ], { windowsHide: true, stdio: "ignore" });
  t.after(async () => {
    browser.kill();
    for (let i = 0; browser.exitCode === null && browser.signalCode === null && i < 20; i++) await setTimeout(100);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const page = await eventually(async () => {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return pages.find((item) => item.type === "page" && item.url === "about:blank");
  }, "The local Chromium debugging page did not start.");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
    socket.addEventListener("close", () => reject(new Error("Chromium closed its debugging page before connecting.")), { once: true });
  });
  t.after(() => socket.close());
  let next = 0;
  const pending = new Map();
  const outboundRequests = [];
  const apiResponses = new Map();
  const runtimeErrors = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next;
    if (socket.readyState !== WebSocket.OPEN) {
      reject(new Error(`The Chromium session closed before ${method}.`));
      return;
    }
    const deadline = globalThis.setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Chromium timed out during ${method}.`));
    }, 10000);
    pending.set(id, { resolve, reject, method, deadline });
    socket.send(JSON.stringify({ id, method, params }));
  });
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (request) clearTimeout(request.deadline);
      if (message.error) request?.reject(new Error(`${request.method}: ${message.error.message}`));
      else request?.resolve(message.result);
      return;
    }
    if (message.method === "Fetch.requestPaused") {
      const { requestId, request } = message.params;
      if (request.url.startsWith(origin + "/")) {
        void send("Fetch.continueRequest", { requestId }).catch(() => {});
      } else {
        outboundRequests.push(request.url);
        void send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => {});
      }
    }
    if (message.method === "Network.responseReceived") {
      const { url, status } = message.params.response;
      if (url.startsWith(origin + "/api/")) apiResponses.set(new URL(url).pathname, status);
    }
    if (message.method === "Runtime.exceptionThrown") runtimeErrors.push(message.params.exceptionDetails.text);
  });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    return result.result.value;
  };
  const visit = async (path, text) => {
    await send("Page.navigate", { url: origin + path });
    await eventually(() => evaluate(`location.pathname === ${JSON.stringify(path)}
      && document.readyState === "complete" && document.body?.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`),
    `The page did not render as expected at ${path}.`);
  };

  const verifyMembershipFees = process.env.GYM_SMOKE_MEMBERSHIP_BS === "1";
  if (!verifyMembershipFees) {
    for (const [path, heading, api] of [
      ["/", "Training zones", "/api/public/home"],
      ["/facilities", "Explore the floor", "/api/public/facilities"],
      ["/trainers", "Personal Training", "/api/public/trainers"],
      ["/pricing", "Membership", "/api/public/pricing"],
      ["/shop", "Product Catalog", "/api/public/shop"],
      ["/contact", "Contact", "/api/public/contact"],
    ]) {
      await visit(path, heading);
      await eventually(() => apiResponses.get(api) === 200, `No successful PHP response from ${api}.`);
    }
    await visit("/about", "A simple process, repeated well.");
    const headers = await evaluate(`(async () => {
      const response = await fetch("/");
      return Object.fromEntries(response.headers.entries());
    })()`);
    assert.match(headers["strict-transport-security"], /^max-age=31536000/);
    assert.equal(headers["x-content-type-options"], "nosniff");
    assert.match(headers["x-frame-options"], /^DENY$/i);
    assert.match(headers["content-security-policy"], /script-src 'self'/);
    for (const path of ["/.env", "/.git/config", "/backup.sql", "/assets/unexpected.php"]) {
      assert.equal(await evaluate(`fetch(${JSON.stringify(path)}).then((response) => response.status)`), 403, path);
    }
    for (const path of ["/.well-known/acme-challenge/missing", "/.well-known/pki-validation/missing"]) {
      assert.equal(await evaluate(`fetch(${JSON.stringify(path)}).then((response) => response.status)`), 404, path);
    }
    assert.equal(apiResponses.get("/api/public/footer"), 200);
  }
  await send("Page.navigate", { url: origin + "/admin/settings" });
  await eventually(() => evaluate('location.pathname === "/admin/login" && !!document.querySelector("input[type=email]")'),
    "Anonymous Settings access did not reach sign-in.");
  await evaluate(`(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    for (const [selector, value] of Object.entries(${JSON.stringify({ "input[type=email]": email, "input[type=password]": password })})) {
      const input = document.querySelector(selector);
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    document.querySelector("form").requestSubmit();
  })()`);
  await eventually(() => evaluate('location.pathname === "/admin/members" && document.body?.innerText.includes("Member management")'),
    "The fixture administrator could not sign in to the PHP package.");
  if (verifyMembershipFees) {
    const fixture = await evaluate(`(async () => {
      const session = await fetch("/api/auth/session").then(r => r.json());
      const post = async (path, body) => {
        const response = await fetch(path, { method: "POST", headers: {
          "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken
        }, body: JSON.stringify(body) });
        if (!response.ok) throw new Error(path + " returned " + response.status);
        return response.json();
      };
      const existing = await fetch("/api/members?search=Bhadra%20Billing%20Demo").then(r => r.json());
      let member = existing.members.find(m => m.member_id === "BS-2083-DEMO");
      if (!member) {
        await post("/api/studio/pricing/save", { action: "item", item: { kind: "plan", title: "Monthly BS test",
          price: "NPR 2,500", cadence: "/month", subtitle: "", is_highlighted: false,
          features: [], sort_order: 0, is_active: true } });
        ({ member } = await post("/api/members/save", { member_id: "BS-2083-DEMO", full_name: "Bhadra Billing Demo",
          phone: "9800008312", membership_type: "Monthly BS test", membership_status: "active",
          start_date: "2026-08-26", end_date: "2026-12-15", payment_due_date: "2026-08-28" }));
      }
      const ledger = await fetch("/api/members/fees?id=" + member.id).then(r => r.json());
      return { periods: ledger.outstanding_fees.map(f => f.billing_period_bs), total: ledger.summary.total_due };
    })()`);
    assert.deepEqual(fixture, { periods: ["2083-05", "2083-06", "2083-07", "2083-08"], total: 1000000 });
    await visit("/admin/billing", "Billing");
    await eventually(() => evaluate(`(() => {
      const button = [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "View fee ledger");
      if (!button) return false;
      button.click();
      return true;
    })()`), "Outstanding ledger action missing");
    await eventually(() => evaluate('document.body.innerText.includes("Outstanding membership fees") && document.body.innerText.includes("Original")'),
      "Outstanding ledger did not show fee amounts");
    await eventually(() => evaluate(`(() => {
      const button = [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "New Bill" && !b.disabled);
      if (!button) return false;
      button.click();
      return true;
    })()`), "New Bill action missing");
    await eventually(() => evaluate(`(() => {
      const input = document.querySelector('input[placeholder="Start typing a name"]');
      if (!input) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"Bhadra Billing Demo");
      input.dispatchEvent(new Event("input",{bubbles:true}));
      return true;
    })()`), "Member finder missing");
    await eventually(() => evaluate(`(() => {
      const result = [...document.querySelectorAll("button")].find(b => b.textContent.includes("BS-2083-DEMO"));
      if (!result) return false;
      result.click();
      return true;
    })()`), "Demo member missing");
    await eventually(() => evaluate(`["Bhadra","Ashoj","Kartik","Mangsir"].every(month =>
      document.body.innerText.includes(month + " 2083 Membership Fee"))`), "Outstanding BS fee rows missing in Billing");
    if (process.env.GYM_SMOKE_FRESH_WRITES === "1") {
      const results = await evaluate(`(async () => {
        const session = await fetch("/api/auth/session").then(r => r.json());
        const data = await fetch("/api/members?search=Bhadra%20Billing%20Demo").then(r => r.json());
        const member = data.members.find(m => m.member_id === "BS-2083-DEMO");
        const ledger = await fetch("/api/members/fees?id=" + member.id).then(r => r.json());
        const post = (url, body, extra) => fetch("/api/" + url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken, ...extra },
          body: JSON.stringify(body)
        });
        const payment = { memberId: member.id, feeIds: [ledger.outstanding_fees[0].id],
          amountMinor: 12500, paymentMethod: "cash" };
        const key = {"Idempotency-Key": crypto.randomUUID()};
        const first = await post("membership/payments", payment, key);
        const retry = await post("membership/payments", payment, key);
        const invoice = await first.json();
        const receipt = await fetch("/api/invoices/receipt?id=" + invoice.invoice_id);
        const attendance = await post("attendance/change", { memberId: member.id, date: "2026-08-28", action: "mark" });
        const stock = await post("inventory/catalog/save", {
          entity: "product", openingStock: "2.750",
          fields: { title: "Fresh install fixture", category: "Fixture", sku: "CPANEL-FRESH",
            inventory_enabled: true, low_stock_threshold: "3" }
        });
        const reports = await fetch("/api/admin/reports?start=2026-08-28&end=2026-08-28");
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 32;
        const image = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
        const upload = (photo) => {
          const form = new FormData();
          form.append("memberId", member.id);
          form.append("photo", photo, "fixture.png");
          return fetch("/api/members/upload-photo", {
            method: "POST", headers: { "X-CSRF-Token": session.csrfToken }, body: form
          });
        };
        const invalidPhoto = await upload(new Blob(["invalid photo"], { type: "image/png" }));
        const validPhoto = await upload(image);
        const photo = (await validPhoto.json()).url;
        const privatePhoto = photo ? await fetch(photo) : null;
        const csrf = await post("members/save", {}, { "X-CSRF-Token": "invalid" });
        const logout = await post("auth/logout", {});
        const afterLogout = await fetch("/api/members");
        const anonymousPhoto = photo ? await fetch(photo) : null;
        return { first: first.status, retry: retry.status, sameInvoice: (await retry.json()).invoice_id === invoice.invoice_id,
          receipt: receipt.status, attendance: attendance.status, stock: stock.status, reports: reports.status,
          invalidPhoto: invalidPhoto.status, validPhoto: validPhoto.status, privatePhoto: privatePhoto?.status,
          anonymousPhoto: anonymousPhoto?.status,
          csrf: csrf.status, logout: logout.status, afterLogout: afterLogout.status };
      })()`);
      assert.deepEqual(results, { first: 201, retry: 200, sameInvoice: true, receipt: 200, attendance: 200,
        stock: 201, reports: 200, invalidPhoto: 422, validPhoto: 201, privatePhoto: 200, anonymousPhoto: 401,
        csrf: 403, logout: 200, afterLogout: 401 });
    }
    assert.deepEqual(runtimeErrors, []);
    assert.ok(!outboundRequests.some((value) => /supabase/i.test(new URL(value).hostname)));
    return;
  }
  for (const [path, heading] of [
    ["/admin", "Quick actions"],
    ["/admin/attendance", "Attendance"],
    ["/admin/holidays", "Recurring Holiday Templates"],
    ["/admin/billing", "Billing"],
    ["/admin/inventory", "Inventory"],
    ["/admin/reports", "Monthly reports"],
    ["/admin/settings", "Single-gym settings"],
    ["/admin/legacy-import", "Import Legacy Gym Data"],
    ["/studio", "Edit your public website"],
    ["/studio/home", "Home Content"],
    ["/studio/facilities", "Facilities Page Content"],
    ["/studio/trainers", "Trainer Page Dynamic Content"],
    ["/studio/pricing", "Pricing Page Content"],
    ["/studio/testimonials", "Add Testimonial"],
    ["/studio/proshop", "ProShop Page Content"],
    ["/studio/contact", "Contact Page Content"],
    ["/studio/footer", "Footer Content"],
  ]) {
    await visit(path, heading);
    if (path === "/admin/settings") {
      await eventually(() => apiResponses.get("/api/admin/backups") === 200,
        "The Settings backup listing did not return a successful PHP response.");
    }
  }
  await send("Page.navigate", { url: origin + "/admin/home" });
  await eventually(() => evaluate('location.pathname === "/studio/home" && document.body?.innerText.includes("Home Content")'),
    "The historical Homepage editor link did not redirect to Studio.");
  assert.ok([...apiResponses].every(([, status]) => status < 500));
  assert.deepEqual(runtimeErrors, []);
  assert.ok(!outboundRequests.some((value) => /supabase/i.test(new URL(value).hostname)));
});
