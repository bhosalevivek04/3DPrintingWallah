import type { NextRequest } from "next/server";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function normalizeOrigin(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Validates Origin / Referer / Fetch Metadata headers on state-changing admin requests
 * to defend cookie-authenticated endpoints against Cross-Site Request Forgery (CSRF).
 */
export function validateCsrfRequest(req: NextRequest): {
  valid: boolean;
  reason?: string;
} {
  if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
    return { valid: true };
  }

  const fetchSite = req.headers.get("sec-fetch-site")?.toLowerCase().trim();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return {
      valid: false,
      reason: `Cross-site request blocked (Sec-Fetch-Site: ${fetchSite}).`,
    };
  }

  const allowedOrigins = new Set<string>();
  const hostHeader =
    req.headers.get("x-forwarded-host") || req.headers.get("host");
  const protoHeader =
    req.headers.get("x-forwarded-proto") ||
    req.nextUrl.protocol.replace(":", "") ||
    "http";

  if (hostHeader) {
    allowedOrigins.add(`${protoHeader}://${hostHeader}`.toLowerCase());
  }
  if (req.nextUrl?.origin && req.nextUrl.origin !== "null") {
    allowedOrigins.add(req.nextUrl.origin.toLowerCase());
  }

  const configuredOrigin = normalizeOrigin(process.env.NEXT_PUBLIC_APP_URL ?? null);
  if (configuredOrigin) {
    allowedOrigins.add(configuredOrigin);
  }

  const originHeader = req.headers.get("origin");
  if (originHeader) {
    const normalized = normalizeOrigin(originHeader);
    if (!normalized || !allowedOrigins.has(normalized)) {
      return {
        valid: false,
        reason: "Origin header mismatch on state-changing request.",
      };
    }
    return { valid: true };
  }

  const refererHeader = req.headers.get("referer");
  if (refererHeader) {
    const normalizedRef = normalizeOrigin(refererHeader);
    if (!normalizedRef || !allowedOrigins.has(normalizedRef)) {
      return {
        valid: false,
        reason: "Referer origin mismatch on state-changing request.",
      };
    }
    return { valid: true };
  }

  const hasSessionCookie = Boolean(req.cookies?.get("nwl_admin_session")?.value);
  if (hasSessionCookie || process.env.NODE_ENV === "production") {
    return {
      valid: false,
      reason: "Missing Origin/Referer header on state-changing request.",
    };
  }

  return { valid: true };
}
