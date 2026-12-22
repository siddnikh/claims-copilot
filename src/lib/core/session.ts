import { CoreFault, soapRequest, text, type CoreOperation, type SoapFields, type SoapNode } from "@/lib/core/soap";

export type SessionOptions = {
  url: string;
  username: string;
  password: string;
  timeoutMs: number;
  // Refresh before the core's limits (5 min / 25 calls) with margin for 2-6 s in-flight latency.
  maxAgeMs: number;
  maxCalls: number;
  // How many times one call may log in again after SESSION_EXPIRED before giving up.
  maxRelogins: number;
  fetch?: typeof fetch;
};

type Session = { token: string; issuedAt: number; ttlMs: number; calls: number };

export class SessionManager {
  private session: Session | null = null;
  private loginInFlight: Promise<Session> | null = null;
  private loginCount = 0;

  constructor(private readonly opts: SessionOptions) {}

  get logins() {
    return this.loginCount;
  }

  invalidate(token?: string) {
    if (!token || this.session?.token === token) this.session = null;
  }

  private usable(s: Session | null): s is Session {
    if (!s) return false;
    const age = Date.now() - s.issuedAt;
    return age < Math.min(this.opts.maxAgeMs, s.ttlMs) && s.calls < this.opts.maxCalls;
  }

  private login(timeoutMs: number): Promise<Session> {
    if (this.loginInFlight) return this.loginInFlight;
    const started = Date.now();
    this.loginInFlight = soapRequest(
      "Login",
      { Username: this.opts.username, Password: this.opts.password },
      { url: this.opts.url, timeoutMs, fetch: this.opts.fetch },
    )
      .then((res) => {
        const token = text(res, "SessionToken");
        if (!token) throw new Error("core Login returned no SessionToken");
        const expires = Number(text(res, "ExpiresInSeconds"));
        this.loginCount++;
        // Measure age from the request start: the server's clock started somewhere in that window.
        const session: Session = { token, issuedAt: started, ttlMs: Number.isFinite(expires) && expires > 0 ? expires * 1000 : Infinity, calls: 0 };
        this.session = session;
        return session;
      })
      .finally(() => {
        this.loginInFlight = null;
      });
    return this.loginInFlight;
  }

  // Reserves one call on the current session (logging in if needed) and returns its token.
  private async acquire(timeoutMs: number): Promise<string> {
    for (;;) {
      if (this.usable(this.session)) {
        this.session.calls++;
        return this.session.token;
      }
      if (this.session && !this.loginInFlight) this.session = null;
      await this.login(timeoutMs);
    }
  }

  async call(operation: Exclude<CoreOperation, "Login">, fields: SoapFields, deadline = Infinity): Promise<SoapNode> {
    let lastFault: CoreFault | null = null;
    for (let relogins = 0; relogins <= this.opts.maxRelogins; relogins++) {
      const timeoutMs = Math.max(1_000, Math.min(this.opts.timeoutMs, deadline - Date.now()));
      const token = await this.acquire(timeoutMs);
      try {
        return await soapRequest(operation, { SessionToken: token, ...fields }, { url: this.opts.url, timeoutMs, fetch: this.opts.fetch });
      } catch (err) {
        if (!(err instanceof CoreFault) || err.code !== "SESSION_EXPIRED") throw err;
        lastFault = err;
        this.invalidate(token);
        if (Date.now() >= deadline) break;
      }
    }
    throw lastFault ?? new Error(`core ${operation}: session could not be established`);
  }
}
