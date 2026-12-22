import { describe, expect, test } from "bun:test";
import { CoreFault, CoreTransportError, buildEnvelope, escapeXml, parseEnvelope } from "@/lib/core/soap";
import { formatRupees, parseRupeesToPaise } from "@/lib/core/amount";
import { backoffDelay, DEFAULT_RETRY } from "@/lib/core/retry";

const wrap = (body: string) =>
  `<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:core="http://starrhealth.example/core/v1"><soapenv:Body>${body}</soapenv:Body></soapenv:Envelope>`;

describe("envelope", () => {
  test("escapes XML special characters and strips control characters", () => {
    expect(escapeXml(`a<b>&"c'\u0001`)).toBe("a&lt;b&gt;&amp;&quot;c&apos;");
  });

  test("builds a namespaced SOAP 1.1 body", () => {
    const xml = buildEnvelope("Login", { Username: "sandbox", Password: "p<&>", Skip: undefined, Empty: null });
    expect(xml).toContain(`xmlns:c="http://starrhealth.example/core/v1"`);
    expect(xml).toContain("<c:Login><c:Username>sandbox</c:Username><c:Password>p&lt;&amp;&gt;</c:Password><c:Empty/></c:Login>");
    expect(xml).not.toContain("Skip");
  });
});

describe("parseEnvelope", () => {
  test("returns the response element with string leaves", () => {
    const res = parseEnvelope("Login", wrap("<core:LoginResponse><core:SessionToken>00123</core:SessionToken></core:LoginResponse>"), 200);
    expect(res.SessionToken).toBe("00123");
  });

  test("turns faults into typed CoreFault with retryability", () => {
    const fault = (code: string) =>
      wrap(`<soapenv:Fault><faultcode>soapenv:Client</faultcode><faultstring>msg</faultstring><detail><core:ErrorCode>${code}</core:ErrorCode></detail></soapenv:Fault>`);
    const busy = (() => {
      try {
        parseEnvelope("GetPolicy", fault("SYSTEM_BUSY"), 500);
      } catch (e) {
        return e;
      }
    })() as CoreFault;
    expect(busy).toBeInstanceOf(CoreFault);
    expect(busy.code).toBe("SYSTEM_BUSY");
    expect(busy.faultstring).toBe("msg");
    expect(busy.retryable).toBe(true);
    expect(() => parseEnvelope("GetPolicy", fault("POLICY_NOT_FOUND"), 500)).toThrow(expect.objectContaining({ code: "POLICY_NOT_FOUND", retryable: false }));
    expect(() => parseEnvelope("GetPolicy", fault("INVALID_REQUEST"), 400)).toThrow(expect.objectContaining({ retryable: false }));
  });

  test("a 502 HTML page is a retryable transport error", () => {
    expect(() => parseEnvelope("GetPolicy", "<html><body>Bad gateway</body></html>", 502)).toThrow(CoreTransportError);
    expect(() => parseEnvelope("GetPolicy", "<html><body>Bad gateway</body></html>", 502)).toThrow(expect.objectContaining({ retryable: true }));
  });
});

describe("amounts", () => {
  test("parses core rupee strings into paise without float error", () => {
    expect(parseRupeesToPaise("12345.5")).toBe(1234550);
    expect(parseRupeesToPaise("500000")).toBe(50000000);
    expect(parseRupeesToPaise("0.29")).toBe(29);
    expect(parseRupeesToPaise("1,23,456.78")).toBe(12345678);
    expect(parseRupeesToPaise("")).toBeNull();
    expect(() => parseRupeesToPaise("abc")).toThrow();
  });

  test("formats paise as rupees with two decimals", () => {
    expect(formatRupees(1234550)).toBe("12345.50");
    expect(formatRupees(5)).toBe("0.05");
    expect(formatRupees(0)).toBe("0.00");
  });
});

test("backoff is capped and jittered", () => {
  expect(backoffDelay(1, DEFAULT_RETRY, () => 1)).toBe(500);
  expect(backoffDelay(3, DEFAULT_RETRY, () => 1)).toBe(2000);
  expect(backoffDelay(20, DEFAULT_RETRY, () => 1)).toBe(DEFAULT_RETRY.maxDelayMs);
  expect(backoffDelay(3, DEFAULT_RETRY, () => 0)).toBe(0);
});
