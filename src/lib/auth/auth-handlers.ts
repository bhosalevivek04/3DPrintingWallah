import { NextRequest, NextResponse } from "next/server";
import { validateCsrfRequest } from "@/lib/auth/csrf";
import { verifyDummyPassword, verifyPassword } from "@/lib/auth/password";
import { getPermissionsForRole } from "@/lib/auth/permissions";
import {
  checkUnknownEmailRateLimit,
  extractClientIp,
  recordUnknownEmailFailure,
} from "@/lib/auth/rate-limiter";
import {
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SESSION_TTL_SECONDS,
  AdminSessionConfigError,
  getSessionCookieOptions,
  hashSessionToken,
  signSessionToken,
  verifySessionToken,
} from "@/lib/auth/session";
import { requireAdminApiSession } from "@/lib/auth/admin-guard";
import {
  AdminAuthStore,
  prismaAdminAuthRepository,
} from "@/lib/repositories/admin-auth-repository";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GENERIC_AUTH_ERROR = "Invalid email or password.";
const LOCKOUT_AUTH_ERROR =
  "Too many failed sign-in attempts. Please wait and try again later.";

export interface AuthRouteDependencies {
  authStore?: AdminAuthStore;
  secretOverride?: string;
  nowMsOverride?: number;
}

export async function handleAdminLogin(
  req: NextRequest,
  deps: AuthRouteDependencies = {}
): Promise<NextResponse> {
  const csrf = validateCsrfRequest(req);
  if (!csrf.valid) {
    return NextResponse.json(
      { success: false, error: "Request origin validation failed." },
      { status: 403 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  if (!rawBody || typeof rawBody !== "object") {
    return NextResponse.json(
      { success: false, error: "Invalid request payload." },
      { status: 400 }
    );
  }

  const body = rawBody as Record<string, unknown>;
  const rawEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const rawPassword = typeof body.password === "string" ? body.password : "";

  if (!rawEmail || !EMAIL_PATTERN.test(rawEmail) || !rawPassword || rawPassword.length > 128) {
    return NextResponse.json(
      { success: false, error: "Please provide a valid email address and password." },
      { status: 400 }
    );
  }

  const nowMs = deps.nowMsOverride ?? Date.now();
  const nowDate = new Date(nowMs);
  const clientIp = extractClientIp(req.headers);
  const userAgent = req.headers.get("user-agent") ?? undefined;
  const store = deps.authStore ?? prismaAdminAuthRepository;

  try {
    const record = await store.findByEmailWithHash(rawEmail);

    // 1. Unknown email: mitigate timing side-channel + apply secondary IP throttle
    if (!record) {
      const ipStatus = checkUnknownEmailRateLimit(clientIp, rawEmail, nowMs);
      if (!ipStatus.allowed) {
        return NextResponse.json(
          { success: false, error: LOCKOUT_AUTH_ERROR },
          {
            status: 429,
            headers: {
              "Retry-After": String(ipStatus.retryAfterSeconds),
              "Cache-Control": "no-store",
            },
          }
        );
      }

      await verifyDummyPassword(rawPassword);
      const nextIpStatus = recordUnknownEmailFailure(clientIp, rawEmail, nowMs);
      if (nextIpStatus.blocked) {
        return NextResponse.json(
          { success: false, error: LOCKOUT_AUTH_ERROR },
          {
            status: 429,
            headers: {
              "Retry-After": String(nextIpStatus.retryAfterSeconds),
              "Cache-Control": "no-store",
            },
          }
        );
      }

      return NextResponse.json(
        { success: false, error: GENERIC_AUTH_ERROR },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    // 2. Reject persistently locked accounts BEFORE authenticating (even with valid password)
    if (record.lockedUntil && record.lockedUntil.getTime() > nowMs) {
      await verifyDummyPassword(rawPassword);
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((record.lockedUntil.getTime() - nowMs) / 1000)
      );
      await store.recordAuditEvent({
        adminId: record.user.id,
        action: "ADMIN_LOGIN_BLOCKED_LOCKED",
        entityType: "AdminUser",
        entityId: record.user.id,
        metadata: { ip: clientIp, lockedUntil: record.lockedUntil.toISOString() },
      });

      return NextResponse.json(
        { success: false, error: LOCKOUT_AUTH_ERROR },
        {
          status: 429,
          headers: {
            "Retry-After": String(retryAfterSeconds),
            "Cache-Control": "no-store",
          },
        }
      );
    }

    // 3. Verify password hash in constant time
    const passwordMatches = await verifyPassword(rawPassword, record.passwordHash);

    // 4. Reject invalid password or inactive admin atomically
    if (!passwordMatches || !record.user.isActive) {
      const outcome = await store.recordFailedLoginAttempt(record.user.id, {
        now: nowDate,
      });

      await store.recordAuditEvent({
        adminId: record.user.id,
        action: record.user.isActive
          ? "ADMIN_LOGIN_FAILED"
          : "ADMIN_LOGIN_BLOCKED_INACTIVE",
        entityType: "AdminUser",
        entityId: record.user.id,
        metadata: {
          ip: clientIp,
          failedLoginAttempts: outcome.failedLoginAttempts,
        },
      });

      if (outcome.lockedUntil && outcome.lockedUntil.getTime() > nowMs) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((outcome.lockedUntil.getTime() - nowMs) / 1000)
        );
        return NextResponse.json(
          { success: false, error: LOCKOUT_AUTH_ERROR },
          {
            status: 429,
            headers: {
              "Retry-After": String(retryAfterSeconds),
              "Cache-Control": "no-store",
            },
          }
        );
      }

      return NextResponse.json(
        { success: false, error: GENERIC_AUTH_ERROR },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    // 5. Success: reset failure counters + record lastLoginAt + persist hashed AdminSession in Neon
    const nowSeconds = Math.floor(nowMs / 1000);
    const { token, tokenHash, payload } = await signSessionToken(record.user.id, {
      ttlSeconds: ADMIN_SESSION_TTL_SECONDS,
      secretOverride: deps.secretOverride,
      nowSeconds,
    });

    await store.recordSuccessfulLogin(record.user.id, nowDate);
    const persistedSession = await store.createSession({
      adminId: record.user.id,
      tokenHash,
      expiresAt: new Date(payload.exp * 1000),
      ipAddress: clientIp,
      userAgent,
    });

    await store.recordAuditEvent({
      adminId: record.user.id,
      action: "ADMIN_LOGIN_SUCCESS",
      entityType: "AdminUser",
      entityId: record.user.id,
      metadata: { sessionId: persistedSession.id, ip: clientIp },
    });

    const response = NextResponse.json(
      {
        success: true,
        user: record.user,
        permissions: getPermissionsForRole(record.user.role),
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );

    response.cookies.set(
      ADMIN_SESSION_COOKIE_NAME,
      token,
      getSessionCookieOptions()
    );

    return response;
  } catch (error) {
    if (error instanceof AdminSessionConfigError) {
      console.error("[API /api/admin/auth/login] Auth configuration error:", error.message);
      return NextResponse.json(
        { success: false, error: "Authentication service is not configured." },
        { status: 503 }
      );
    }

    console.error("[API /api/admin/auth/login] Unexpected error during authentication");
    return NextResponse.json(
      { success: false, error: "Unable to complete sign-in at this time." },
      { status: 500 }
    );
  }
}

export async function handleAdminLogout(
  req: NextRequest,
  deps: AuthRouteDependencies = {}
): Promise<NextResponse> {
  const csrf = validateCsrfRequest(req);
  if (!csrf.valid) {
    return NextResponse.json(
      { success: false, error: "Request origin validation failed." },
      { status: 403 }
    );
  }

  const rawToken = req.cookies.get(ADMIN_SESSION_COOKIE_NAME)?.value;
  if (rawToken) {
    const store = deps.authStore ?? prismaAdminAuthRepository;
    const tokenHash = await hashSessionToken(rawToken);
    const rev = await store.revokeSessionByTokenHash(tokenHash, new Date());

    if (rev.revoked && rev.adminId) {
      await store.recordAuditEvent({
        adminId: rev.adminId,
        action: "ADMIN_LOGOUT",
        entityType: "AdminUser",
        entityId: rev.adminId,
        metadata: { sessionId: rev.sessionId },
      });
    } else {
      // Fallback audit check if signature valid even without matching row
      const payload = await verifySessionToken(rawToken, {
        secretOverride: deps.secretOverride,
      });
      if (payload) {
        await store.recordAuditEvent({
          adminId: payload.sub,
          action: "ADMIN_LOGOUT",
          entityType: "AdminUser",
          entityId: payload.sub,
        });
      }
    }
  }

  const response = NextResponse.json(
    { success: true, message: "Signed out successfully." },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );

  response.cookies.set(ADMIN_SESSION_COOKIE_NAME, "", getSessionCookieOptions(0));
  return response;
}

export async function handleGetAdminSession(
  req: NextRequest,
  deps: AuthRouteDependencies = {}
): Promise<NextResponse> {
  const gate = await requireAdminApiSession(req, {
    authStoreOverride: deps.authStore,
    secretOverride: deps.secretOverride,
    nowMsOverride: deps.nowMsOverride,
  });

  if (!gate.ok) {
    return gate.response;
  }

  return NextResponse.json(
    {
      authenticated: true,
      user: gate.session.user,
      permissions: gate.session.permissions,
      expiresAt: gate.session.expiresAt,
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
