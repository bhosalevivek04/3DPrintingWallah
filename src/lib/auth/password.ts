import crypto from "node:crypto";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const SALT_BYTES = 16;
const MAX_PASSWORD_LEN = 128;

function assertServerSidePasswordContext(): void {
  if (typeof window !== "undefined") {
    throw new Error("Password hashing utilities cannot run in a browser context.");
  }
}

function scryptAsync(
  password: string,
  saltHex: string,
  N: number,
  r: number,
  p: number,
  keyLen: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      Buffer.from(saltHex, "hex"),
      keyLen,
      { N, r, p, maxmem: 64 * 1024 * 1024 },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      }
    );
  });
}

/**
 * Validates password strength for provisioning or password rotation.
 */
export function validatePasswordStrength(password: string): {
  valid: boolean;
  message?: string;
} {
  if (typeof password !== "string" || password.length < 12) {
    return {
      valid: false,
      message: "Password must be at least 12 characters long.",
    };
  }
  if (password.length > MAX_PASSWORD_LEN) {
    return {
      valid: false,
      message: `Password must not exceed ${MAX_PASSWORD_LEN} characters.`,
    };
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    return {
      valid: false,
      message:
        "Password must include at least one uppercase letter, one lowercase letter, and one number.",
    };
  }
  return { valid: true };
}

/**
 * Hashes a plaintext password using scrypt with a 16-byte cryptographic random salt.
 * Output format: `scrypt$N=16384,r=8,p=1$<saltHex>$<hashHex>`
 */
export async function hashPassword(password: string): Promise<string> {
  assertServerSidePasswordContext();
  if (!password || password.length > MAX_PASSWORD_LEN) {
    throw new Error("Invalid password length for hashing.");
  }

  const saltHex = crypto.randomBytes(SALT_BYTES).toString("hex");
  const derived = await scryptAsync(
    password,
    saltHex,
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    KEY_LEN
  );

  return `scrypt$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${saltHex}$${derived.toString("hex")}`;
}

/**
 * Constant-time password verification against a stored scrypt hash.
 */
export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  assertServerSidePasswordContext();
  if (
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > MAX_PASSWORD_LEN ||
    typeof storedHash !== "string"
  ) {
    return false;
  }

  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt") {
    return false;
  }

  const paramMatch = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(parts[1]);
  if (!paramMatch) return false;

  const N = Number(paramMatch[1]);
  const r = Number(paramMatch[2]);
  const p = Number(paramMatch[3]);
  const saltHex = parts[2];
  const expectedHex = parts[3];

  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 1024 ||
    !/^[0-9a-f]+$/i.test(saltHex) ||
    !/^[0-9a-f]+$/i.test(expectedHex)
  ) {
    return false;
  }

  try {
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (expectedBuf.length === 0) return false;
    const actualBuf = await scryptAsync(
      password,
      saltHex,
      N,
      r,
      p,
      expectedBuf.length
    );
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

const DUMMY_HASH =
  "scrypt$N=16384,r=8,p=1$00112233445566778899aabbccddeeff$" + "00".repeat(KEY_LEN);

/**
 * Mitigates user-enumeration timing leaks when an email address is not found.
 */
export async function verifyDummyPassword(password: string): Promise<void> {
  await verifyPassword(password || "dummy-password-check", DUMMY_HASH);
}
