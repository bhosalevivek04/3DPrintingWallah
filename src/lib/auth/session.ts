/**
 * Edge & Cloudflare Workers compatible HTTP-only Session Token Signer, Hasher & Verifier.
 * Uses Web Crypto (HMAC-SHA256 + SHA-256) exclusively so Next.js Middleware and Node handlers share one implementation.
 * Authoritative revocation and active-user validation are persisted in Neon PostgreSQL (`AdminSession`).
 */

export const ADMIN_SESSION_COOKIE_NAME = "nwl_admin_session";
export const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours
const MIN_SECRET_LENGTH = 32;

export interface AdminSessionTokenPayload {
  jti: string;
  sub: string;
  iat: number;
  exp: number;
}

export class AdminSessionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdminSessionConfigError";
  }
}

function getAuthSecret(secretOverride?: string): string {
  const secret = (secretOverride ?? process.env.AUTH_SECRET ?? "").trim();
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new AdminSessionConfigError(
      "AUTH_SECRET must be configured with at least 32 characters."
    );
  }
  return secret;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded =
      input.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (input.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  return globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

function generateSecureSessionId(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

/**
 * Computes a lowercase hex SHA-256 digest of a raw session token for storage in `AdminSession.tokenHash`.
 * Raw session tokens are never stored in the database.
 */
export async function hashSessionToken(token: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token)
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
    ""
  );
}

/**
 * Signs an opaque, role-free session token storing only a CSPRNG session ID, admin ID, and timestamps.
 */
export async function signSessionToken(
  adminId: string,
  options: { ttlSeconds?: number; secretOverride?: string; nowSeconds?: number } = {}
): Promise<{ token: string; tokenHash: string; payload: AdminSessionTokenPayload }> {
  const secret = getAuthSecret(options.secretOverride);
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = options.ttlSeconds ?? ADMIN_SESSION_TTL_SECONDS;

  const payload: AdminSessionTokenPayload = {
    jti: generateSecureSessionId(),
    sub: adminId,
    iat: nowSeconds,
    exp: nowSeconds + ttl,
  };

  const payloadSegment = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sigBuffer = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payloadSegment)
  );
  const sigSegment = toBase64Url(new Uint8Array(sigBuffer));
  const token = `${payloadSegment}.${sigSegment}`;
  const tokenHash = await hashSessionToken(token);

  return {
    token,
    tokenHash,
    payload,
  };
}

/**
 * Verifies HMAC signature, payload structure, and expiration.
 * Server-side session revocation and user status are verified against Neon PostgreSQL (`AdminSession`).
 */
export async function verifySessionToken(
  token: string | undefined | null,
  options: { secretOverride?: string; nowSeconds?: number } = {}
): Promise<AdminSessionTokenPayload | null> {
  if (!token || typeof token !== "string") return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [payloadSegment, sigSegment] = parts;
  if (!payloadSegment || !sigSegment) return null;

  const sigBytes = fromBase64Url(sigSegment);
  const payloadBytes = fromBase64Url(payloadSegment);
  if (!sigBytes || !payloadBytes) return null;

  let secret: string;
  try {
    secret = getAuthSecret(options.secretOverride);
  } catch {
    return null;
  }

  try {
    const key = await importHmacKey(secret);
    const sigCopy = new Uint8Array(sigBytes.length);
    sigCopy.set(sigBytes);
    const isValidSig = await globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      sigCopy,
      new TextEncoder().encode(payloadSegment)
    );
    if (!isValidSig) return null;

    const decoded = JSON.parse(
      new TextDecoder().decode(payloadBytes)
    ) as Partial<AdminSessionTokenPayload>;

    if (
      typeof decoded.jti !== "string" ||
      !decoded.jti ||
      typeof decoded.sub !== "string" ||
      !decoded.sub ||
      typeof decoded.iat !== "number" ||
      typeof decoded.exp !== "number"
    ) {
      return null;
    }

    const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (decoded.exp <= nowSeconds) {
      return null;
    }

    return {
      jti: decoded.jti,
      sub: decoded.sub,
      iat: decoded.iat,
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

export function getSessionCookieOptions(maxAgeSeconds = ADMIN_SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: maxAgeSeconds,
  };
}
