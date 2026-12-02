import { describe, expect, it } from "vitest";

import { normalizeCanvasEmbedUrl } from "../src/client/components/collaboration-canvas-url";

describe("canvas webpage addresses", () => {
  it.each([
    [" HTTPS://Example.com:443/path?q=hello%20there#section ", "https://example.com/path?q=hello%20there#section"],
    ["https://public.example.org:8443/frame", "https://public.example.org:8443/frame"],
    ["https://8.8.8.8/", "https://8.8.8.8/"],
  ])("accepts and normalizes %s", (input, expected) => {
    expect(normalizeCanvasEmbedUrl(input)).toBe(expected);
  });

  it.each([
    "http://example.com/",
    "javascript:alert(1)",
    '<iframe src="https://example.com"></iframe>',
    "https://name:secret@example.com/",
    "https://localhost./",
    "https://dev.internal/",
    "https://intranet/",
    "https://127.1/",
    "https://169.254.169.254/",
    "https://192.168.1.10/",
    "https://100.64.0.1/",
    "https://[::ffff:127.0.0.1]/",
    "https://[fd00::1]/",
  ])("rejects %s", (input) => {
    expect(normalizeCanvasEmbedUrl(input)).toBeNull();
  });
});
