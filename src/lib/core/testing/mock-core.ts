import { XMLParser } from "fast-xml-parser";
import { escapeXml } from "@/lib/core/soap";

const parser = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false });

type Policy = {
  PolicyNumber: string;
  Plan: string;
  MemberName: string;
  Age: string;
  Gender: string;
  DateOfBirth: string;
  SumInsured: string;
  FirstPolicyStartDate: string;
};

export type MockCoreOptions = {
  maxCallsPerSession: number;
  policies: Record<string, Policy>;
};

// A local imitation of the core sandbox, with knobs to inject the failures the real one shows.
export class MockCore {
  readonly server: ReturnType<typeof Bun.serve>;
  readonly calls: Record<string, number> = {};
  readonly sessions = new Map<string, { calls: number }>();
  readonly submissions = new Map<string, { claimId: string; reference: string; decision: string; amount: string }>();
  readonly claims = new Map<string, { reference: string; amount: string; status: string }>();
  faultsSent: Record<string, number> = {};

  busyNext = 0;
  busyAlways = false;
  expireNextSessionImmediately = 0;
  delayMs = 0;
  delayNext: number[] = [];
  loginDelayMs = 0;
  private seq = 0;

  constructor(private readonly opts: MockCoreOptions) {
    this.server = Bun.serve({ port: 0, fetch: (req) => this.handle(req) });
  }

  static start(overrides: Partial<MockCoreOptions> = {}) {
    return new MockCore({
      maxCallsPerSession: 25,
      policies: {
        STH2400074: {
          PolicyNumber: "STH2400074",
          Plan: "SMART",
          MemberName: "Geeta Menon",
          Age: "52",
          Gender: "F",
          DateOfBirth: "1974-03-09",
          SumInsured: "500000",
          FirstPolicyStartDate: "2024-01-20",
        },
      },
      ...overrides,
    });
  }

  get url() {
    return `http://localhost:${this.server.port}/core`;
  }

  stop() {
    this.server.stop(true);
  }

  private fault(code: string, message: string, status = 500) {
    this.faultsSent[code] = (this.faultsSent[code] ?? 0) + 1;
    return this.xml(
      `<soapenv:Fault><faultcode>soapenv:${code === "SYSTEM_BUSY" ? "Server" : "Client"}</faultcode><faultstring>${message}</faultstring>` +
        `<detail><core:ErrorCode>${code}</core:ErrorCode></detail></soapenv:Fault>`,
      status,
    );
  }

  private xml(body: string, status = 200) {
    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" ` +
        `xmlns:core="http://starrhealth.example/core/v1"><soapenv:Body>${body}</soapenv:Body></soapenv:Envelope>`,
      { status, headers: { "Content-Type": "text/xml" } },
    );
  }

  private async handle(req: Request): Promise<Response> {
    const op = (req.headers.get("SOAPAction") ?? "").replace(/"/g, "").split("/").pop() ?? "";
    this.calls[op] = (this.calls[op] ?? 0) + 1;
    const doc = parser.parse(await req.text());
    const args = (doc?.Envelope?.Body?.[op] ?? {}) as Record<string, string>;

    const delay = op === "Login" ? this.loginDelayMs : (this.delayNext.shift() ?? this.delayMs);
    if (delay) await Bun.sleep(delay);

    if (this.busyAlways || this.busyNext > 0) {
      this.busyNext = Math.max(0, this.busyNext - 1);
      return this.fault("SYSTEM_BUSY", "System busy, try again");
    }

    if (op === "Login") {
      if (args.Username !== "sandbox" || args.Password !== "starr-sandbox") return this.fault("INVALID_REQUEST", "Bad credentials", 400);
      const token = `tok-${++this.seq}`;
      this.sessions.set(token, { calls: 0 });
      if (this.expireNextSessionImmediately > 0) {
        this.expireNextSessionImmediately--;
        this.sessions.delete(token);
      }
      return this.xml(`<core:LoginResponse><core:SessionToken>${token}</core:SessionToken><core:ExpiresInSeconds>300</core:ExpiresInSeconds></core:LoginResponse>`);
    }

    const session = this.sessions.get(args.SessionToken ?? "");
    if (!session || session.calls >= this.opts.maxCallsPerSession) {
      this.sessions.delete(args.SessionToken ?? "");
      return this.fault("SESSION_EXPIRED", "Session expired, log in again");
    }
    session.calls++;

    if (op === "GetPolicy") {
      const p = this.opts.policies[args.PolicyNumber ?? ""];
      if (!p) return this.fault("POLICY_NOT_FOUND", "No such policy");
      const fields = Object.entries(p).map(([k, v]) => `<core:${k}>${escapeXml(v)}</core:${k}>`).join("");
      return this.xml(`<core:GetPolicyResponse><core:Policy>${fields}</core:Policy></core:GetPolicyResponse>`);
    }

    if (op === "SubmitClaimDecision") {
      if (!args.ClaimId || !["APPROVE", "PARTIAL", "REJECT", "QUERY"].includes(args.Decision ?? "")) {
        return this.fault("INVALID_REQUEST", "Invalid decision", 400);
      }
      const existing = args.RequestId ? this.submissions.get(args.RequestId) : undefined;
      const reference = existing?.reference ?? `STRMOCK${String(++this.seq).padStart(6, "0")}`;
      if (!existing) {
        this.submissions.set(args.RequestId || `anon-${this.seq}`, { claimId: args.ClaimId, reference, decision: args.Decision!, amount: args.PayableAmount ?? "" });
        // The real core echoes amounts as a JS number string ("12345.5").
        this.claims.set(args.ClaimId, { reference, amount: String(Number(args.PayableAmount)), status: "DECIDED" });
      }
      return this.xml(
        `<core:SubmitClaimDecisionResponse><core:ReferenceNumber>${reference}</core:ReferenceNumber><core:Status>RECORDED</core:Status></core:SubmitClaimDecisionResponse>`,
      );
    }

    if (op === "GetClaimStatus") {
      const c = this.claims.get(args.ClaimId ?? "");
      return this.xml(
        `<core:GetClaimStatusResponse><core:Status>${c?.status ?? "PENDING"}</core:Status><core:ReferenceNumber>${c?.reference ?? ""}</core:ReferenceNumber>` +
          `<core:PayableAmount>${c?.amount ?? ""}</core:PayableAmount></core:GetClaimStatusResponse>`,
      );
    }

    return this.fault("INVALID_REQUEST", "Unknown operation", 400);
  }
}
