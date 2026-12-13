/**
 * Client IP extraction + secondary in-isolate throttle strictly for unknown-email probes.
 * Known administrator accounts use persistent PostgreSQL lockout tracking (`AdminUser.failedLoginAttempts`,
 * `AdminUser.lockedUntil`) in Neon via `PrismaAdminAuthRepository`.
 *
 * IMPORTANT: Because the schema intentionally omits an IP-attempt table, unknown-email throttling across
 * distributed Cloudflare Worker edge isolates should be paired with Cloudflare WAF Rate Limiting rules.
 */

const MAX_UNKNOWN_EMAIL_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000;

interface RateEntry {
  failures: number;
  firstFailureAt: number;
  blockedUntil: number;
}

const globalUnknownRateStore = globalThis as unknown as {
  __adminUnknownEmailRateLimitMap?: Map<string, RateEntry>;
};

function getRateMap(): Map<string, RateEntry> {
  if (!globalUnknownRateStore.__adminUnknownEmailRateLimitMap) {
    globalUnknownRateStore.__adminUnknownEmailRateLimitMap = new Map();
  }
  return globalUnknownRateStore.__adminUnknownEmailRateLimitMap;
}

function buildKeys(ip: string, email: string): string[] {
  const safeIp = ip.trim() || "unknown-ip";
  const safeEmail = email.trim().toLowerCase() || "unknown-email";
  return [`unknown-ip:${safeIp}`, `unknown-acct:${safeIp}:${safeEmail}`];
}

function pruneStale(nowMs: number): void {
  const map = getRateMap();
  for (const [k, entry] of map.entries()) {
    if (entry.blockedUntil <= nowMs && nowMs - entry.firstFailureAt > WINDOW_MS) {
      map.delete(k);
    }
  }
}

export function extractClientIp(headers: Headers): string {
  const cfIp = headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.split(",")[0].trim();

  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();

  const realIp = headers.get("x-real-ip");
  if (realIp) return realIp.trim();

  return "127.0.0.1";
}

export function checkUnknownEmailRateLimit(
  ip: string,
  email: string,
  nowMs = Date.now()
): { allowed: boolean; retryAfterSeconds: number } {
  pruneStale(nowMs);
  const map = getRateMap();
  let maxBlockedUntil = 0;

  for (const key of buildKeys(ip, email)) {
    const entry = map.get(key);
    if (entry && entry.blockedUntil > nowMs) {
      maxBlockedUntil = Math.max(maxBlockedUntil, entry.blockedUntil);
    }
  }

  if (maxBlockedUntil > nowMs) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((maxBlockedUntil - nowMs) / 1000)),
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordUnknownEmailFailure(
  ip: string,
  email: string,
  nowMs = Date.now()
): { blocked: boolean; retryAfterSeconds: number } {
  pruneStale(nowMs);
  const map = getRateMap();
  let blockedUntil = 0;

  for (const key of buildKeys(ip, email)) {
    const existing = map.get(key);
    if (!existing || nowMs - existing.firstFailureAt > WINDOW_MS) {
      map.set(key, {
        failures: 1,
        firstFailureAt: nowMs,
        blockedUntil: 0,
      });
      continue;
    }

    const nextFailures = existing.failures + 1;
    const nextBlockedUntil =
      nextFailures >= MAX_UNKNOWN_EMAIL_ATTEMPTS ? nowMs + WINDOW_MS : existing.blockedUntil;

    map.set(key, {
      failures: nextFailures,
      firstFailureAt: existing.firstFailureAt,
      blockedUntil: nextBlockedUntil,
    });

    if (nextBlockedUntil > nowMs) {
      blockedUntil = Math.max(blockedUntil, nextBlockedUntil);
    }
  }

  if (blockedUntil > nowMs) {
    return {
      blocked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((blockedUntil - nowMs) / 1000)),
    };
  }

  return { blocked: false, retryAfterSeconds: 0 };
}

export function _resetLoginRateLimiterForTest(): void {
  getRateMap().clear();
}
