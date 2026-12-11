import { describe, expect, it } from "vitest";
import { releaseLine } from "./desktopRelease";

describe("releaseLine", () => {
  it("formats a desktop release", () => {
    expect(releaseLine("desktop-v0.2.0", "2026-12-07T22:37:36Z")).toBe(
      "Version 0.2.0 · Dec 7, 2026",
    );
  });
  it("leaves the date out when it isn't there", () => {
    expect(releaseLine("desktop-v1.10.3", null)).toBe("Version 1.10.3");
  });
  it("refuses other tags, so nothing unexpected reaches the page", () => {
    expect(releaseLine("v0.21.0", "2026-12-07T22:37:36Z")).toBeNull();
    expect(releaseLine("desktop-v0.2.0-rc1", null)).toBeNull();
    expect(releaseLine("desktop-v<script>", null)).toBeNull();
    expect(releaseLine(undefined, undefined)).toBeNull();
  });
});
