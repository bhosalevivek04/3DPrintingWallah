const TOKEN_VERSION = "r2v1";

export interface UploadAuthorization {
  kind: "upload";
  key: string;
  email: string;
  idempotencyKey: string;
  fileName: string;
  fileSize: number;
  expiresAt: number;
}

export interface CustomerDownloadAuthorization {
  kind: "customer-download";
  referenceId: string;
  email: string;
  expiresAt: number;
}

function signingSecret(override?: string): string {
  const secret = (override ?? process.env.AUTH_SECRET)?.trim() ?? "";
  if (secret.length < 32) throw new Error("AUTH_SECRET is not configured.");
  return secret;
}

function encode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decode(value: string): Uint8Array | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function sign(payload: object, secretOverride?: string): Promise<string> {
  const payloadPart = encode(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signingSecret(secretOverride)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${TOKEN_VERSION}.${payloadPart}`));
  return `${TOKEN_VERSION}.${payloadPart}.${encode(new Uint8Array(signature))}`;
}

async function verify<T extends { expiresAt: number }>(token: string, secretOverride?: string): Promise<T | null> {
  const [version, payloadPart, signaturePart, extra] = token.split(".");
  if (version !== TOKEN_VERSION || !payloadPart || !signaturePart || extra) return null;
  const signature = decode(signaturePart);
  const payloadBytes = decode(payloadPart);
  if (!signature || !payloadBytes) return null;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(signingSecret(secretOverride)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    if (!(await crypto.subtle.verify("HMAC", key, signature as BufferSource, new TextEncoder().encode(`${TOKEN_VERSION}.${payloadPart}`)))) return null;
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as T;
    if (!Number.isFinite(payload.expiresAt) || payload.expiresAt <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function issueUploadAuthorization(input: Omit<UploadAuthorization, "kind" | "expiresAt">, ttlMs = 15 * 60_000, secretOverride?: string) {
  return sign({ ...input, kind: "upload", expiresAt: Date.now() + ttlMs } satisfies UploadAuthorization, secretOverride);
}

export async function verifyUploadAuthorization(token: string, secretOverride?: string): Promise<UploadAuthorization | null> {
  const payload = await verify<UploadAuthorization>(token, secretOverride);
  return payload?.kind === "upload" ? payload : null;
}

export function issueCustomerDownloadAuthorization(referenceId: string, email: string, ttlMs = 30 * 24 * 60 * 60_000, secretOverride?: string) {
  return sign({ kind: "customer-download", referenceId, email: email.trim().toLowerCase(), expiresAt: Date.now() + ttlMs } satisfies CustomerDownloadAuthorization, secretOverride);
}

export async function verifyCustomerDownloadAuthorization(token: string, secretOverride?: string): Promise<CustomerDownloadAuthorization | null> {
  const payload = await verify<CustomerDownloadAuthorization>(token, secretOverride);
  return payload?.kind === "customer-download" ? payload : null;
}
