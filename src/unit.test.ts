import { describe, expect, it } from "vitest";
import { generateSecret, signPayload, verifySignature } from "./deliveries/signature.js";
import { isSuccess, retryDelayMs } from "./deliveries/backoff.js";
import { assertSafeUrl, isPrivateAddress, UnsafeUrlError } from "./deliveries/url-guard.js";
import { matchesEventType } from "./events/matching.js";
import { generateApiKey, hashApiKey, looksLikeApiKey } from "./auth/api-key.js";
import { toPage } from "./common/pagination.js";
import { loadConfig } from "./config.js";
import { EVENT_TYPE_PATTERN } from "./endpoints/endpoints.module.js";

describe("signature", () => {
  const secret = generateSecret();
  const body = JSON.stringify({ hello: "world" });
  const now = 1_800_000_000;

  it("verifies a payload it signed", () => {
    expect(verifySignature(secret, body, signPayload(secret, body, now), now)).toBe(true);
  });

  it("rejects a changed body, a wrong secret and an old timestamp", () => {
    const header = signPayload(secret, body, now);
    expect(verifySignature(secret, body + " ", header, now)).toBe(false);
    expect(verifySignature(generateSecret(), body, header, now)).toBe(false);
    expect(verifySignature(secret, body, header, now + 301)).toBe(false);
  });

  it("rejects malformed headers", () => {
    expect(verifySignature(secret, body, "garbage", now)).toBe(false);
    expect(verifySignature(secret, body, "t=abc,v1=00", now)).toBe(false);
  });
});

describe("backoff", () => {
  it("doubles the delay and caps it", () => {
    const mid = () => 0.5; // no jitter
    expect(retryDelayMs(1, 1000, 60_000, mid)).toBe(1000);
    expect(retryDelayMs(2, 1000, 60_000, mid)).toBe(2000);
    expect(retryDelayMs(4, 1000, 60_000, mid)).toBe(8000);
    expect(retryDelayMs(20, 1000, 60_000, mid)).toBe(60_000);
  });

  it("keeps jitter within ±20%", () => {
    expect(retryDelayMs(1, 1000, 60_000, () => 0)).toBe(800);
    expect(retryDelayMs(1, 1000, 60_000, () => 0.999)).toBeLessThanOrEqual(1200);
  });

  it("treats only 2xx as delivered", () => {
    expect(isSuccess(200)).toBe(true);
    expect(isSuccess(204)).toBe(true);
    expect(isSuccess(301)).toBe(false);
    expect(isSuccess(500)).toBe(false);
  });
});

describe("url guard", () => {
  const strict = { allowPrivateUrls: false, allowInsecureUrls: false };
  const resolveTo = (ips: string[]) => async () => ips;

  it("flags private and loopback addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.10", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
  });

  it("allows a public https URL", async () => {
    await expect(assertSafeUrl("https://hooks.example.com/x", strict, resolveTo(["93.184.216.34"]))).resolves.toBeInstanceOf(URL);
  });

  it("blocks http, credentials and hosts that resolve to private addresses", async () => {
    await expect(assertSafeUrl("http://hooks.example.com", strict, resolveTo(["93.184.216.34"]))).rejects.toThrow(UnsafeUrlError);
    await expect(assertSafeUrl("https://u:p@hooks.example.com", strict, resolveTo(["93.184.216.34"]))).rejects.toThrow(UnsafeUrlError);
    await expect(assertSafeUrl("https://evil.example.com", strict, resolveTo(["127.0.0.1"]))).rejects.toThrow(UnsafeUrlError);
    await expect(assertSafeUrl("https://[::1]/x", strict)).rejects.toThrow(UnsafeUrlError);
  });

  it("allows localhost when the policy says so", async () => {
    await expect(assertSafeUrl("http://localhost:4000", { allowPrivateUrls: true, allowInsecureUrls: true })).resolves.toBeInstanceOf(URL);
  });
});

describe("event types", () => {
  it("matches exact types, wildcards and prefixes", () => {
    expect(matchesEventType("*", "order.created")).toBe(true);
    expect(matchesEventType("order.*", "order.created")).toBe(true);
    expect(matchesEventType("order.*", "orders.created")).toBe(false);
    expect(matchesEventType("order.created", "order.created")).toBe(true);
    expect(matchesEventType("order.created", "order.paid")).toBe(false);
  });

  it("validates subscription patterns", () => {
    for (const ok of ["*", "order.created", "order.*", "invoice_item.updated"]) expect(EVENT_TYPE_PATTERN.test(ok), ok).toBe(true);
    for (const bad of ["Order.Created", "order.", ".order", "order.*.x", "or der"]) expect(EVENT_TYPE_PATTERN.test(bad), bad).toBe(false);
  });
});

describe("api keys", () => {
  it("stores only a hash and a short hint", () => {
    const { key, hash, hint } = generateApiKey();
    expect(looksLikeApiKey(key)).toBe(true);
    expect(hash).toBe(hashApiKey(key));
    expect(hash).not.toContain(key);
    expect(key.endsWith(hint)).toBe(true);
  });
});

describe("pagination and config", () => {
  it("returns a cursor only when there is another page", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(toPage(rows, 2)).toEqual({ data: [{ id: "a" }, { id: "b" }], nextCursor: "b" });
    expect(toPage(rows, 3)).toEqual({ data: rows, nextCursor: null });
  });

  it("is strict about URLs in production", () => {
    const prod = loadConfig({ DATABASE_URL: "postgres://x", NODE_ENV: "production" });
    expect(prod.allowPrivateUrls).toBe(false);
    expect(prod.allowInsecureUrls).toBe(false);
    const dev = loadConfig({ DATABASE_URL: "postgres://x", MAX_ATTEMPTS: "3" });
    expect(dev.allowPrivateUrls).toBe(true);
    expect(dev.maxAttempts).toBe(3);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
});
