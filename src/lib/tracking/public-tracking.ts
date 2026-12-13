import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const TRACKING_WINDOW_MS = 15 * 60 * 1000;
const TRACKING_MAX_ATTEMPTS = 10;

// Worker-isolate throttle is a secondary control; configure Cloudflare WAF rate limits for global enforcement.

export function generatePublicTrackingReference(prefix: "NWL-ORD" | "NWL-REQ"): string {
  return `${prefix}-${randomBytes(24).toString("hex").toUpperCase()}`;
}

type TrackingRateEntry = { count: number; resetAt: number };
const globalTrackingRate = globalThis as typeof globalThis & {
  __publicTrackingRate?: Map<string, TrackingRateEntry>;
};

function getRateMap(): Map<string, TrackingRateEntry> {
  globalTrackingRate.__publicTrackingRate ??= new Map();
  return globalTrackingRate.__publicTrackingRate;
}

export function extractTrackingClientIp(headers: Headers): string {
  return (
    headers.get("cf-connecting-ip")?.split(",")[0]?.trim() ||
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    headers.get("x-real-ip")?.trim() ||
    "unknown-ip"
  );
}

export function checkPublicTrackingRateLimit(
  ip: string,
  now = Date.now()
): { allowed: boolean; retryAfterSeconds: number } {
  const map = getRateMap();
  for (const [key, entry] of map) {
    if (entry.resetAt <= now) map.delete(key);
  }
  const key = ip.trim() || "unknown-ip";
  const current = map.get(key);
  if (!current || current.resetAt <= now) {
    map.set(key, { count: 1, resetAt: now + TRACKING_WINDOW_MS });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (current.count >= TRACKING_MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }
  current.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

/** Fixed-length digest comparison avoids length-based timingSafeEqual errors. */
export function constantTimeTextEqual(candidate: string, expected: string): boolean {
  const candidateDigest = createHash("sha256").update(candidate).digest();
  const expectedDigest = createHash("sha256").update(expected).digest();
  return timingSafeEqual(candidateDigest, expectedDigest);
}

export function trackingEmailMatches(candidate: string, stored: string | null | undefined): boolean {
  const normalizedCandidate = candidate.trim().toLowerCase();
  const normalizedStored = stored?.trim().toLowerCase() ?? "";
  return constantTimeTextEqual(normalizedCandidate, normalizedStored) && normalizedStored.length > 0;
}

export function resetPublicTrackingRateLimitForTests(): void {
  getRateMap().clear();
}
