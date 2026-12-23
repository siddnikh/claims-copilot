import { describe, expect, test } from "bun:test";
import { maskAadhaar, maskDigitRuns, redactText, safeError, safeErrorText, stripQuery } from "@/lib/redact";

describe("redaction", () => {
  test("masks long digit runs but keeps short numbers", () => {
    expect(maskDigitRuns("aadhaar 1234 5678 9012, card 4111-1111-1111-1111")).toBe("aadhaar XXXXXXXX9012, card XXXXXXXXXXXX1111");
    expect(maskDigitRuns("policy STH2400074 HTTP 502 amount 1234550")).toBe("policy STH2400074 HTTP 502 amount 1234550");
  });

  test("masks Aadhaar numbers in the display format", () => {
    expect(maskAadhaar("UID 1234 5678 9012 and 123456789012")).toBe("UID XXXX XXXX 9012 and XXXX XXXX 9012");
  });

  test("drops markup and truncates", () => {
    expect(redactText(`core GetPolicy: bad <?xml version="1.0"?><Envelope><MemberName>Asha</MemberName></Envelope>`)).toBe(
      "core GetPolicy: bad [markup removed]",
    );
    expect(redactText("x".repeat(500))).toHaveLength(200);
  });

  test("safeError keeps name and code, never the stack", () => {
    const err = Object.assign(new Error("unique constraint failed"), { code: "P2002" });
    expect(safeError(err)).toEqual({ name: "Error", code: "P2002", message: "unique constraint failed" });
    expect(safeErrorText(err)).toBe("Error [P2002]: unique constraint failed");
    expect(safeErrorText(err)).not.toContain(" at ");
  });

  test("withholds Prisma validation messages, which echo the written values", () => {
    const err = new Error("Invalid `db.page.update()` invocation: { extraction: { patient_name: 'Asha Rao' } }");
    err.name = "PrismaClientValidationError";
    expect(safeErrorText(err)).toBe("PrismaClientValidationError: query rejected (details withheld)");
  });

  test("handles non-Error throws", () => {
    expect(safeErrorText("plain 123456789012345")).toBe("NonError: plain XXXXXXXXXXX2345");
    expect(safeErrorText({ a: 1 })).toBe('NonError: {"a":1}');
  });

  test("strips query strings from URLs", () => {
    expect(stripQuery("https://bucket.s3.amazonaws.com/claims/a.pdf?X-Amz-Signature=abc&X-Amz-Credential=k")).toBe(
      "https://bucket.s3.amazonaws.com/claims/a.pdf",
    );
    expect(stripQuery("not a url?token=1")).toBe("not a url");
  });
});
