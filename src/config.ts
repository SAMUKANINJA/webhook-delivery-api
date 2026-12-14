/** Runtime settings, read once from the environment. */
export interface AppConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  /** Total delivery attempts before a delivery is marked DEAD. */
  maxAttempts: number;
  /** Delay before the first retry, doubled on every attempt. */
  retryBaseMs: number;
  retryMaxMs: number;
  requestTimeoutMs: number;
  /** Lets endpoints point at localhost or private networks. Keep off in production. */
  allowPrivateUrls: boolean;
  /** Lets endpoints use plain http. Keep off in production. */
  allowInsecureUrls: boolean;
  /** Runs the delivery worker inside the API process. */
  runWorker: boolean;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes"].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && value !== undefined && value !== "" ? n : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const production = env.NODE_ENV === "production";
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  return {
    port: int(env.PORT, 3000),
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL ?? "redis://localhost:6379",
    maxAttempts: int(env.MAX_ATTEMPTS, 6),
    retryBaseMs: int(env.RETRY_BASE_MS, 30_000),
    retryMaxMs: int(env.RETRY_MAX_MS, 6 * 60 * 60 * 1000),
    requestTimeoutMs: int(env.REQUEST_TIMEOUT_MS, 10_000),
    allowPrivateUrls: bool(env.ALLOW_PRIVATE_URLS, !production),
    allowInsecureUrls: bool(env.ALLOW_INSECURE_URLS, !production),
    runWorker: bool(env.RUN_WORKER, true),
  };
}

export const APP_CONFIG = Symbol("APP_CONFIG");
