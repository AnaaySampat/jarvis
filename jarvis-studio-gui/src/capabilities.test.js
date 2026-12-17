// The phone's native HTTP scope (capabilities/phone-research.json) is a list of URL
// patterns. A pattern that leaves the port out matches only the default port, so
// `http://*/*` refused every MCP server on a port ("url not allowed on the configured
// scope", device run 2026-12-17). The plugin parses them with the urlpattern crate, which
// follows the same spec as Node's URLPattern.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const research = JSON.parse(
  readFileSync(new URL("../src-tauri/capabilities/phone-research.json", import.meta.url), "utf8"),
);
const patterns = research.permissions
  .filter((p) => p.identifier === "http:allow-fetch")
  .flatMap((p) => p.allow.map((a) => new URLPattern(a.url)));
const allowed = (url) => patterns.some((p) => p.test(url));

describe("phone-research HTTP scope", () => {
  it("reaches a server on a port, as an MCP server usually is", () => {
    expect(allowed("http://100.101.102.103:8931/mcp")).toBe(true);
    expect(allowed("https://notes.example.com:8443/mcp")).toBe(true);
  });

  it("still reaches the default ports", () => {
    expect(allowed("https://example.com/article")).toBe(true);
    expect(allowed("http://example.com/")).toBe(true);
  });

  it("allows only http and https", () => {
    expect(allowed("file:///sdcard/notes.txt")).toBe(false);
    expect(allowed("ftp://example.com/")).toBe(false);
  });
});
