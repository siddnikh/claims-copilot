import { expect, mock, test } from "bun:test";

mock.module("server-only", () => ({}));
const { sameOrigin } = await import("@/lib/auth/dal");

const req = (headers: Record<string, string>) => new Request("http://localhost:3000/api/auth/sign-in", { method: "POST", headers: { host: "localhost:3000", ...headers } });

test("same-origin checks", () => {
  expect(sameOrigin(req({ origin: "http://localhost:3000" }))).toBe(true);
  expect(sameOrigin(req({ origin: "https://evil.example" }))).toBe(false);
  expect(sameOrigin(req({}))).toBe(true);
  // Referrer-Policy: no-referrer makes browsers send Origin: null on same-origin POSTs.
  expect(sameOrigin(req({ origin: "null", "sec-fetch-site": "same-origin" }))).toBe(true);
  expect(sameOrigin(req({ origin: "null", "sec-fetch-site": "cross-site" }))).toBe(false);
  expect(sameOrigin(req({ origin: "null" }))).toBe(false);
});
