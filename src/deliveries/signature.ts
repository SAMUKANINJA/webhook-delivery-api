import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "webhook-signature";

export function generateSecret(): string {
  return "whsec_" + randomBytes(24).toString("base64url");
}

/**
 * Signs a payload the same way Stripe-style webhooks do:
 * HMAC-SHA256 over `${timestamp}.${body}`, sent as `t=<unix seconds>,v1=<hex>`.
 */
export function signPayload(secret: string, body: string, timestamp: number): string {
  const mac = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

/**
 * Verifies a signature header. Receivers can copy this function.
 * Rejects signatures older than `toleranceSeconds` to block replays.
 */
export function verifySignature(secret: string, body: string, header: string, now = Math.floor(Date.now() / 1000), toleranceSeconds = 300): boolean {
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1) return false;
  if (Math.abs(now - t) > toleranceSeconds) return false;
  const expected = signPayload(secret, body, t).split("v1=")[1];
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(parts.v1, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
