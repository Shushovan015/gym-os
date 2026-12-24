import { describe, expect, it, beforeEach } from "vitest";
import { initializeMotionMode, getMotionMode } from "./preferences";

describe("motion preference with HashRouter URLs", () => {
  beforeEach(() => { window.localStorage.clear(); window.history.replaceState(null, "", "/"); });
  it("reads motion from hash query", () => {
    window.history.replaceState(null, "", "/#/admin/billing?motion=off");
    initializeMotionMode(); expect(getMotionMode()).toBe("off");
  });
  it("still reads motion from plain search", () => {
    window.history.replaceState(null, "", "/?motion=auto#/login");
    initializeMotionMode(); expect(getMotionMode()).toBe("auto");
  });
  it("defaults when absent", () => {
    window.history.replaceState(null, "", "/#/login");
    initializeMotionMode(); expect(getMotionMode()).toBe("on");
  });
});
