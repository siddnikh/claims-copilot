import { isRetryable } from "@/lib/core/soap";

export type RetryPolicy = {
  maxAttempts: number;
  // Wall-clock budget for all attempts and waits together; keep well under the 300 s function limit.
  totalBudgetMs: number;
  baseDelayMs: number;
  maxDelayMs: number;
};

export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 6, totalBudgetMs: 120_000, baseDelayMs: 500, maxDelayMs: 8_000 };

export type AttemptInfo = { attempt: number; deadline: number };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Full jitter: uniform in [0, min(max, base * 2^(n-1))].
export function backoffDelay(attempt: number, policy: RetryPolicy, random = Math.random): number {
  const cap = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  return Math.round(random() * cap);
}

export class RetryExhaustedError extends Error {
  readonly attempts: number;
  readonly lastError: unknown;
  constructor(attempts: number, lastError: unknown, reason: string) {
    super(`core call gave up after ${attempts} attempt(s) (${reason}): ${(lastError as Error)?.message ?? String(lastError)}`, {
      cause: lastError,
    });
    this.name = "RetryExhaustedError";
    this.attempts = attempts;
    this.lastError = lastError;
  }
}

export async function withRetry<T>(
  fn: (info: AttemptInfo) => Promise<T>,
  policy: RetryPolicy = DEFAULT_RETRY,
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void,
): Promise<T> {
  const deadline = Date.now() + policy.totalBudgetMs;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn({ attempt, deadline });
    } catch (err) {
      if (!isRetryable(err)) throw err;
      if (attempt >= policy.maxAttempts) throw new RetryExhaustedError(attempt, err, "max attempts");
      const delay = backoffDelay(attempt, policy);
      if (Date.now() + delay >= deadline) throw new RetryExhaustedError(attempt, err, "time budget");
      onRetry?.(err, attempt, delay);
      await sleep(delay);
    }
  }
}
