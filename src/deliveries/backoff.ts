/**
 * Delay before the next attempt: base × 2^(attempt − 1), capped, with ±20% jitter
 * so that many failing deliveries do not retry at the same moment.
 */
export function retryDelayMs(attempt: number, baseMs: number, maxMs: number, random: () => number = Math.random): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jitter = 0.8 + random() * 0.4;
  return Math.round(Math.min(maxMs, exp * jitter));
}

/** 2xx means delivered. 4xx other than 408 and 429 will not succeed on retry, but we still retry them to be safe with flaky receivers. */
export function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}
