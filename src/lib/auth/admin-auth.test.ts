import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();

import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { getPrismaClient } from "@/lib/db/prisma";
import {
  hashPassword,
  validatePasswordStrength,
  verifyPassword,
} from "@/lib/auth/password";
import {
  ADMIN_SESSION_COOKIE_NAME,
  getSessionCookieOptions,
  hashSessionToken,
  signSessionToken,
  verifySessionToken,
} from "@/lib/auth/session";
import {
  AdminAuthError,
  SESSION_LAST_SEEN_THROTTLE_MS,
  requireAdminApiSession,
  requireAdminSession,
} from "@/lib/auth/admin-guard";
import { _resetLoginRateLimiterForTest } from "@/lib/auth/rate-limiter";
import {
  handleAdminLogin,
  handleAdminLogout,
  handleGetAdminSession,
} from "@/lib/auth/auth-handlers";
import { middleware } from "@/middleware";
import {
  ACCOUNT_LOCKOUT_DURATION_MS,
  MAX_FAILED_LOGIN_ATTEMPTS,
  prismaAdminAuthRepository,
  type AdminAuthCredentialsRecord,
  type AdminAuthStore,
  type SafeAdminAccount,
} from "@/lib/repositories/admin-auth-repository";

const TEST_SECRET = "test_only_auth_secret_key_for_step_4_7c_verification_123456";

function makeRequest(
  urlPath: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    origin?: string | null;
    secFetchSite?: string;
    ip?: string;
    userAgent?: string;
  } = {}
): NextRequest {
  const method = options.method || "GET";
  const headers = new Headers();
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (options.cookie) {
    headers.set("cookie", `${ADMIN_SESSION_COOKIE_NAME}=${options.cookie}`);
  }
  if (options.origin !== undefined && options.origin !== null) {
    headers.set("origin", options.origin);
  }
  if (options.secFetchSite) {
    headers.set("sec-fetch-site", options.secFetchSite);
  }
  headers.set("host", "localhost:3000");
  if (options.ip) {
    headers.set("x-forwarded-for", options.ip);
  }
  if (options.userAgent) {
    headers.set("user-agent", options.userAgent);
  }

  return new NextRequest(`http://localhost:3000${urlPath}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

function extractCookieToken(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, "Expected Set-Cookie header");
  const match = new RegExp(`${ADMIN_SESSION_COOKIE_NAME}=([^;]+)`).exec(setCookieHeader);
  assert.ok(match && match[1], "Expected non-empty session cookie token");
  return match[1];
}

interface StoredMockSession {
  id: string;
  adminId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  ipAddress?: string;
  userAgent?: string;
  createdAt: Date;
  lastSeenAt: Date;
}

/**
 * Simulates shared persistent PostgreSQL storage (`AdminUser` + `AdminSession` + `AuditLog`)
 * across independent Worker runtime instances without mutating live `admin_users`.
 */
function createSharedPersistentMockDatabase() {
  const usersByEmail = new Map<string, AdminAuthCredentialsRecord>();
  const sessionsByTokenHash = new Map<string, StoredMockSession>();
  const auditLogs: Array<{ adminId: string; action: string }> = [];
  let lastSeenWriteCount = 0;
  let sessionSeq = 0;

  const findByIdRecord = (id: string): AdminAuthCredentialsRecord | null => {
    for (const entry of usersByEmail.values()) {
      if (entry.user.id === id) return entry;
    }
    return null;
  };

  const createStoreInstance = (): AdminAuthStore => ({
    async findByEmailWithHash(email: string) {
      return usersByEmail.get(email.trim().toLowerCase()) ?? null;
    },
    async findById(id: string) {
      return findByIdRecord(id)?.user ?? null;
    },
    async createSession(params) {
      const now = new Date();
      for (const [hash, s] of sessionsByTokenHash.entries()) {
        if (s.adminId === params.adminId && s.expiresAt.getTime() < now.getTime()) {
          sessionsByTokenHash.delete(hash);
        }
      }
      sessionSeq += 1;
      const created: StoredMockSession = {
        id: `sess_${sessionSeq}`,
        adminId: params.adminId,
        tokenHash: params.tokenHash,
        expiresAt: params.expiresAt,
        revokedAt: null,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
        createdAt: now,
        lastSeenAt: now,
      };
      sessionsByTokenHash.set(params.tokenHash, created);
      return created;
    },
    async findSessionByTokenHash(tokenHash: string) {
      const s = sessionsByTokenHash.get(tokenHash);
      if (!s) return null;
      const admin = findByIdRecord(s.adminId);
      if (!admin) return null;
      return {
        session: {
          id: s.id,
          adminId: s.adminId,
          expiresAt: s.expiresAt,
          revokedAt: s.revokedAt,
          createdAt: s.createdAt,
          lastSeenAt: s.lastSeenAt,
        },
        user: { ...admin.user },
        passwordUpdatedAt: admin.passwordUpdatedAt,
      };
    },
    async touchSessionLastSeen(sessionId: string, now: Date, minOlderThan: Date) {
      for (const s of sessionsByTokenHash.values()) {
        if (
          s.id === sessionId &&
          s.revokedAt === null &&
          s.lastSeenAt.getTime() < minOlderThan.getTime()
        ) {
          s.lastSeenAt = now;
          lastSeenWriteCount += 1;
        }
      }
    },
    async revokeSessionByTokenHash(tokenHash: string, now = new Date()) {
      const s = sessionsByTokenHash.get(tokenHash);
      if (!s) return { revoked: false };
      if (!s.revokedAt) {
        s.revokedAt = now;
      }
      return { revoked: true, adminId: s.adminId, sessionId: s.id };
    },
    async revokeAllSessionsForAdmin(adminId: string, now = new Date()) {
      let count = 0;
      for (const s of sessionsByTokenHash.values()) {
        if (s.adminId === adminId && !s.revokedAt) {
          s.revokedAt = now;
          count += 1;
        }
      }
      return count;
    },
    async recordFailedLoginAttempt(adminId: string, params = {}) {
      const rec = findByIdRecord(adminId);
      if (!rec) return { failedLoginAttempts: 0, lockedUntil: null };
      const now = params.now ?? new Date();
      const maxAttempts = params.maxAttempts ?? MAX_FAILED_LOGIN_ATTEMPTS;
      const lockDurationMs = params.lockoutDurationMs ?? ACCOUNT_LOCKOUT_DURATION_MS;

      if (rec.lockedUntil && rec.lockedUntil.getTime() <= now.getTime()) {
        rec.failedLoginAttempts = 1;
      } else {
        rec.failedLoginAttempts += 1;
      }
      rec.lockedUntil =
        rec.failedLoginAttempts >= maxAttempts
          ? new Date(now.getTime() + lockDurationMs)
          : null;

      return {
        failedLoginAttempts: rec.failedLoginAttempts,
        lockedUntil: rec.lockedUntil,
      };
    },
    async recordSuccessfulLogin(adminId: string, now = new Date()) {
      const rec = findByIdRecord(adminId);
      if (!rec) return;
      rec.failedLoginAttempts = 0;
      rec.lockedUntil = null;
      rec.lastLoginAt = now;
    },
    async recordAuditEvent(params) {
      auditLogs.push({ adminId: params.adminId, action: params.action });
    },
  });

  return {
    usersByEmail,
    sessionsByTokenHash,
    auditLogs,
    getLastSeenWriteCount: () => lastSeenWriteCount,
    createStoreInstance,
  };
}

async function runPersistentAdminAuthTests() {
  const prevSecret = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = TEST_SECRET;

  try {
    _resetLoginRateLimiterForTest();

    // Password hashing & strength checks
    assert.equal(validatePasswordStrength("short").valid, false);
    assert.equal(validatePasswordStrength("WorkshopTestPass99").valid, true);
    const supportHash = await hashPassword("SupportPass123!");
    const adminHash = await hashPassword("SuperAdminPass123!");
    assert.ok(supportHash.startsWith("scrypt$N=16384,r=8,p=1$"));
    assert.equal(await verifyPassword("SupportPass123!", supportHash), true);
    assert.equal(await verifyPassword("WrongPassword!", supportHash), false);

    const db = createSharedPersistentMockDatabase();
    // Simulate two independent Cloudflare Worker isolates sharing only the DB
    const workerIsolateA = db.createStoreInstance();
    const workerIsolateB = db.createStoreInstance();

    const supportUser: SafeAdminAccount = {
      id: "adm_support_1",
      email: "support.test@example.invalid",
      name: "Test Support",
      role: "SUPPORT",
      isActive: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const superAdminUser: SafeAdminAccount = {
      id: "adm_super_1",
      email: "owner.test@example.invalid",
      name: "Test Owner",
      role: "SUPER_ADMIN",
      isActive: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const inactiveUser: SafeAdminAccount = {
      id: "adm_inactive_1",
      email: "inactive.test@example.invalid",
      name: "Inactive Staff",
      role: "WORKSHOP_LEAD",
      isActive: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    db.usersByEmail.set(supportUser.email, {
      user: supportUser,
      passwordHash: supportHash,
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
      passwordUpdatedAt: null,
    });
    db.usersByEmail.set(superAdminUser.email, {
      user: superAdminUser,
      passwordHash: adminHash,
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
      passwordUpdatedAt: null,
    });
    db.usersByEmail.set(inactiveUser.email, {
      user: inactiveUser,
      passwordHash: adminHash,
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
      passwordUpdatedAt: null,
    });

    // 1 & 2. Successful login creates persistent hashed session (no raw token in DB, no passwordHash leak)
    const loginTimeMs = Date.now();
    const loginRes = await handleAdminLogin(
      makeRequest("/api/admin/auth/login", {
        method: "POST",
        origin: "http://localhost:3000",
        ip: "10.0.0.1",
        userAgent: "TestAgent/1.0",
        body: {
          email: supportUser.email,
          password: "SupportPass123!",
          role: "SUPER_ADMIN", // Client role must be ignored
        },
      }),
      { authStore: workerIsolateA, secretOverride: TEST_SECRET, nowMsOverride: loginTimeMs }
    );
    assert.equal(loginRes.status, 200);
    const loginJson = await loginRes.json();
    assert.equal(loginJson.success, true);
    assert.equal(loginJson.user.role, "SUPPORT");
    assert.equal("passwordHash" in loginJson.user, false);

    const setCookie = loginRes.headers.get("set-cookie");
    assert.ok(setCookie?.includes("HttpOnly"));
    assert.ok(setCookie?.toLowerCase().includes("samesite=lax"));
    assert.ok(setCookie?.includes("Path=/"));
    const cookieToken = extractCookieToken(setCookie);

    const expectedTokenHash = await hashSessionToken(cookieToken);
    assert.notEqual(expectedTokenHash, cookieToken);
    const storedSession = db.sessionsByTokenHash.get(expectedTokenHash);
    assert.ok(storedSession, "Expected persistent AdminSession row keyed by tokenHash");
    assert.equal(storedSession.tokenHash, expectedTokenHash);
    assert.equal(storedSession.adminId, supportUser.id);
    assert.equal(storedSession.ipAddress, "10.0.0.1");
    assert.equal(storedSession.userAgent, "TestAgent/1.0");
    assert.equal(db.sessionsByTokenHash.has(cookieToken), false);

    // Production Secure cookie attribute
    const originalEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    assert.equal(getSessionCookieOptions().secure, true);
    (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;

    // 3. Valid session passes + lastSeenAt update is throttled (<5m skips write, >=5m writes)
    const sessionCheck1 = await handleGetAdminSession(
      makeRequest("/api/admin/auth/session", { cookie: cookieToken }),
      {
        authStore: workerIsolateB,
        secretOverride: TEST_SECRET,
        nowMsOverride: loginTimeMs + 60 * 1000, // +1 min
      }
    );
    assert.equal(sessionCheck1.status, 200);
    assert.equal(db.getLastSeenWriteCount(), 0);

    const sessionCheck2 = await handleGetAdminSession(
      makeRequest("/api/admin/auth/session", { cookie: cookieToken }),
      {
        authStore: workerIsolateB,
        secretOverride: TEST_SECRET,
        nowMsOverride: loginTimeMs + SESSION_LAST_SEEN_THROTTLE_MS + 1000,
      }
    );
    assert.equal(sessionCheck2.status, 200);
    assert.equal(db.getLastSeenWriteCount(), 1);

    // 4. Expired session rejected (both DB expiresAt and cookie exp)
    const savedExp = storedSession.expiresAt;
    storedSession.expiresAt = new Date(loginTimeMs - 1000);
    const dbExpiredRes = await handleGetAdminSession(
      makeRequest("/api/admin/auth/session", { cookie: cookieToken }),
      { authStore: workerIsolateA, secretOverride: TEST_SECRET, nowMsOverride: loginTimeMs }
    );
    assert.equal(dbExpiredRes.status, 401);
    storedSession.expiresAt = savedExp;

    const expiredToken = await signSessionToken(supportUser.id, {
      ttlSeconds: -10,
      secretOverride: TEST_SECRET,
    });
    assert.equal(
      await verifySessionToken(expiredToken.token, { secretOverride: TEST_SECRET }),
      null
    );

    // 14. Live DB role change takes effect immediately without trusting stale session claims
    db.usersByEmail.get(supportUser.email)!.user.role = "WORKSHOP_LEAD";
    const updatedRoleSession = await handleGetAdminSession(
      makeRequest("/api/admin/auth/session", { cookie: cookieToken }),
      { authStore: workerIsolateB, secretOverride: TEST_SECRET, nowMsOverride: loginTimeMs }
    );
    assert.equal(updatedRoleSession.status, 200);
    const updatedRoleJson = await updatedRoleSession.json();
    assert.equal(updatedRoleJson.user.role, "WORKSHOP_LEAD");
    assert.ok(updatedRoleJson.permissions.includes("catalogue:write"));
    db.usersByEmail.get(supportUser.email)!.user.role = "SUPPORT";

    // 15. RBAC & CSRF enforcement
    await assert.rejects(
      () =>
        requireAdminSession({
          roles: ["SUPER_ADMIN"],
          tokenOverride: cookieToken,
          secretOverride: TEST_SECRET,
          authStoreOverride: workerIsolateA,
        }),
      (err: unknown) => err instanceof AdminAuthError && err.status === 403
    );

    const csrfBlocked = await requireAdminApiSession(
      makeRequest("/api/admin/products", {
        method: "POST",
        origin: "https://evil.example",
        cookie: cookieToken,
      }),
      { secretOverride: TEST_SECRET, authStoreOverride: workerIsolateA }
    );
    assert.equal(csrfBlocked.ok, false);
    if (!csrfBlocked.ok) assert.equal(csrfBlocked.response.status, 403);

    // 5, 6 & 7. Cross-instance logout invalidation (Isolate B logs out -> Isolate A rejected!)
    const logoutRes = await handleAdminLogout(
      makeRequest("/api/admin/auth/logout", {
        method: "POST",
        origin: "http://localhost:3000",
        cookie: cookieToken,
      }),
      { authStore: workerIsolateB, secretOverride: TEST_SECRET }
    );
    assert.equal(logoutRes.status, 200);
    assert.ok(logoutRes.headers.get("set-cookie")?.includes("Max-Age=0"));
    assert.ok(storedSession.revokedAt !== null, "DB session revokedAt must be set");

    const isolateAReplay = await handleGetAdminSession(
      makeRequest("/api/admin/auth/session", { cookie: cookieToken }),
      { authStore: workerIsolateA, secretOverride: TEST_SECRET }
    );
    assert.equal(isolateAReplay.status, 401);

    // 8, 9 & 16. Inactive user, deleted user, and unknown email anti-enumeration
    const inactiveLoginRes = await handleAdminLogin(
      makeRequest("/api/admin/auth/login", {
        method: "POST",
        origin: "http://localhost:3000",
        ip: "10.0.0.2",
        body: { email: inactiveUser.email, password: "SuperAdminPass123!" },
      }),
      { authStore: workerIsolateA, secretOverride: TEST_SECRET }
    );
    assert.equal(inactiveLoginRes.status, 401);

    const unknownLoginRes = await handleAdminLogin(
      makeRequest("/api/admin/auth/login", {
        method: "POST",
        origin: "http://localhost:3000",
        ip: "10.0.0.3",
        body: { email: "nobody@example.invalid", password: "SuperAdminPass123!" },
      }),
      { authStore: workerIsolateA, secretOverride: TEST_SECRET }
    );
    assert.equal(unknownLoginRes.status, 401);
    assert.equal((await inactiveLoginRes.json()).error, (await unknownLoginRes.json()).error);

    // Active login for owner, then delete owner from DB -> existing session must fail
    const ownerLoginRes = await handleAdminLogin(
      makeRequest("/api/admin/auth/login", {
        method: "POST",
        origin: "http://localhost:3000",
        ip: "10.0.0.4",
        body: { email: superAdminUser.email, password: "SuperAdminPass123!" },
      }),
      { authStore: workerIsolateA, secretOverride: TEST_SECRET }
    );
    assert.equal(ownerLoginRes.status, 200);
    const ownerToken = extractCookieToken(ownerLoginRes.headers.get("set-cookie"));

    const savedOwner = db.usersByEmail.get(superAdminUser.email)!;
    db.usersByEmail.delete(superAdminUser.email);
    const deletedUserSessionRes = await handleGetAdminSession(
      makeRequest("/api/admin/auth/session", { cookie: ownerToken }),
      { authStore: workerIsolateB, secretOverride: TEST_SECRET }
    );
    assert.equal(deletedUserSessionRes.status, 401);
    db.usersByEmail.set(superAdminUser.email, savedOwner);

    // 10, 11 & 12. 5 failed attempts trigger 15m DB lockout; locked user cannot sign in even with right password; reset after expiry
    const t0 = Date.now();
    for (let i = 1; i <= 4; i++) {
      const failRes = await handleAdminLogin(
        makeRequest("/api/admin/auth/login", {
          method: "POST",
          origin: "http://localhost:3000",
          ip: `10.1.0.${i}`, // Different IPs prove DB lockout is cross-IP/cross-isolate
          body: { email: superAdminUser.email, password: "WrongPassword!" },
        }),
        { authStore: workerIsolateA, secretOverride: TEST_SECRET, nowMsOverride: t0 }
      );
      assert.equal(failRes.status, 401);
      assert.equal(savedOwner.failedLoginAttempts, i);
    }

    const fifthFail = await handleAdminLogin(
      makeRequest("/api/admin/auth/login", {
        method: "POST",
        origin: "http://localhost:3000",
        ip: "10.1.0.5",
        body: { email: superAdminUser.email, password: "WrongPassword!" },
      }),
      { authStore: workerIsolateB, secretOverride: TEST_SECRET, nowMsOverride: t0 }
    );
    assert.equal(fifthFail.status, 429);
    assert.equal(savedOwner.failedLoginAttempts, 5);
    assert.ok(savedOwner.lockedUntil && savedOwner.lockedUntil.getTime() === t0 + ACCOUNT_LOCKOUT_DURATION_MS);

    // Valid password still rejected before lockout expiry
    const lockedCorrectPass = await handleAdminLogin(
      makeRequest("/api/admin/auth/login", {
        method: "POST",
        origin: "http://localhost:3000",
        ip: "10.1.0.6",
        body: { email: superAdminUser.email, password: "SuperAdminPass123!" },
      }),
      {
        authStore: workerIsolateA,
        secretOverride: TEST_SECRET,
        nowMsOverride: t0 + 5 * 60 * 1000,
      }
    );
    assert.equal(lockedCorrectPass.status, 429);

    // After 15m lockout expiry, valid password succeeds and resets counters
    const unlockedSuccess = await handleAdminLogin(
      makeRequest("/api/admin/auth/login", {
        method: "POST",
        origin: "http://localhost:3000",
        ip: "10.1.0.7",
        body: { email: superAdminUser.email, password: "SuperAdminPass123!" },
      }),
      {
        authStore: workerIsolateB,
        secretOverride: TEST_SECRET,
        nowMsOverride: t0 + ACCOUNT_LOCKOUT_DURATION_MS + 1000,
      }
    );
    assert.equal(unlockedSuccess.status, 200);
    assert.equal(savedOwner.failedLoginAttempts, 0);
    assert.equal(savedOwner.lockedUntil, null);
    assert.ok(savedOwner.lastLoginAt !== null);

    // 13. Concurrent failures cannot bypass 5-attempt lockout threshold
    const tConcurrent = t0 + ACCOUNT_LOCKOUT_DURATION_MS + 5000;
    const concurrentResults = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        handleAdminLogin(
          makeRequest("/api/admin/auth/login", {
            method: "POST",
            origin: "http://localhost:3000",
            ip: `10.2.0.${idx}`,
            body: { email: superAdminUser.email, password: "WrongPasswordConcurrent!" },
          }),
          {
            authStore: idx % 2 === 0 ? workerIsolateA : workerIsolateB,
            secretOverride: TEST_SECRET,
            nowMsOverride: tConcurrent,
          }
        )
      )
    );
    const statuses = concurrentResults.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 401).length, 4);
    assert.equal(statuses.filter((s) => s === 429).length, 6);
    const afterConcurrent = await workerIsolateA.findByEmailWithHash(superAdminUser.email);
    assert.ok(afterConcurrent && afterConcurrent.failedLoginAttempts >= 5);
    assert.ok(
      afterConcurrent?.lockedUntil && afterConcurrent.lockedUntil.getTime() > tConcurrent
    );

    // Middleware check: unauthenticated API -> 401 JSON, page -> 307 redirect
    const mwApi = await middleware(makeRequest("/api/admin/orders"));
    assert.equal(mwApi.status, 401);
    const mwPage = await middleware(makeRequest("/admin/orders"));
    assert.equal(mwPage.status, 307);

    // Read-only live Neon check against real PrismaAdminAuthRepository (0 writes, 0 admin creation)
    if (process.env.DATABASE_URL) {
      const liveUnknown = await prismaAdminAuthRepository.findByEmailWithHash(
        "nonexistent-step47c-probe@example.invalid"
      );
      assert.equal(liveUnknown, null);
      const liveMissingSession = await prismaAdminAuthRepository.findSessionByTokenHash(
        "00".repeat(32)
      );
      assert.equal(liveMissingSession, null);
    }

    assert.ok(db.auditLogs.some((l) => l.action === "ADMIN_LOGIN_SUCCESS"));
    assert.ok(db.auditLogs.some((l) => l.action === "ADMIN_LOGOUT"));
    assert.ok(db.auditLogs.some((l) => l.action === "ADMIN_LOGIN_BLOCKED_LOCKED"));

    console.log(
      "[PASS] Persistent admin auth mocked checks passed; live Neon reads run only when DATABASE_URL is set."
    );
  } finally {
    if (prevSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = prevSecret;
    _resetLoginRateLimiterForTest();
    const prisma = getPrismaClient();
    if (prisma) {
      await prisma.$disconnect();
    }
  }
}

runPersistentAdminAuthTests().catch((err) => {
  console.error("[FAIL] Persistent admin authentication verification failed:", err);
  process.exit(1);
});
