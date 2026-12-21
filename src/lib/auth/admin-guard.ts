import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextRequest, NextResponse } from "next/server";
import {
  AdminPermission,
  AdminRole,
  getPermissionsForRole,
  hasAllPermissions,
  hasAnyRole,
} from "@/lib/auth/permissions";
import {
  ADMIN_SESSION_COOKIE_NAME,
  hashSessionToken,
  verifySessionToken,
} from "@/lib/auth/session";
import { validateCsrfRequest } from "@/lib/auth/csrf";
import {
  AdminAuthStore,
  SafeAdminAccount,
  prismaAdminAuthRepository,
} from "@/lib/repositories/admin-auth-repository";

export const SESSION_LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes

export type AdminAuthErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "CSRF_FAILED";

export class AdminAuthError extends Error {
  public readonly status: 401 | 403;
  public readonly code: AdminAuthErrorCode;

  constructor(message: string, status: 401 | 403, code: AdminAuthErrorCode) {
    super(message);
    this.name = "AdminAuthError";
    this.status = status;
    this.code = code;
  }
}

export interface VerifiedAdminSession {
  user: SafeAdminAccount;
  permissions: readonly AdminPermission[];
  sessionId: string;
  expiresAt: number;
}

export interface RequireAdminOptions {
  roles?: readonly AdminRole[];
  permissions?: readonly AdminPermission[];
  tokenOverride?: string | null;
  secretOverride?: string;
  authStoreOverride?: AdminAuthStore;
  skipCsrf?: boolean;
  nowMsOverride?: number;
}

function assertServerAuthGuardContext(): void {
  if (typeof window !== "undefined") {
    throw new Error("Admin session guard cannot be executed in browser bundles.");
  }
}

/**
 * Verifies the HTTP-only session cookie signature AND validates the backing
 * `AdminSession` + live `AdminUser` (`isActive`, `role`, `passwordUpdatedAt`) in Neon PostgreSQL.
 */
export async function getVerifiedAdminSession(
  options: Pick<
    RequireAdminOptions,
    "tokenOverride" | "secretOverride" | "authStoreOverride" | "nowMsOverride"
  > = {}
): Promise<VerifiedAdminSession | null> {
  assertServerAuthGuardContext();

  let rawToken = options.tokenOverride;
  if (rawToken === undefined) {
    const cookieStore = await cookies();
    rawToken = cookieStore.get(ADMIN_SESSION_COOKIE_NAME)?.value ?? null;
  }

  if (!rawToken) return null;

  const nowMs = options.nowMsOverride ?? Date.now();
  const payload = await verifySessionToken(rawToken, {
    secretOverride: options.secretOverride,
    nowSeconds: Math.floor(nowMs / 1000),
  });
  if (!payload) return null;

  const store = options.authStoreOverride ?? prismaAdminAuthRepository;
  const tokenHash = await hashSessionToken(rawToken);

  let record;
  try {
    record = await store.findSessionByTokenHash(tokenHash);
  } catch {
    return null;
  }

  if (!record) return null;

  const { session, user, passwordUpdatedAt } = record;

  // Enforce DB revocation, DB expiry, active admin flag, and matching adminId
  if (
    session.adminId !== payload.sub ||
    session.revokedAt !== null ||
    session.expiresAt.getTime() <= nowMs ||
    !user ||
    !user.isActive
  ) {
    return null;
  }

  // Reject sessions created before the administrator's password was rotated
  if (
    passwordUpdatedAt &&
    session.createdAt.getTime() < passwordUpdatedAt.getTime()
  ) {
    return null;
  }

  // Throttled lastSeenAt update (at most once per 5-minute window)
  if (nowMs - session.lastSeenAt.getTime() >= SESSION_LAST_SEEN_THROTTLE_MS) {
    await store.touchSessionLastSeen(
      session.id,
      new Date(nowMs),
      new Date(nowMs - SESSION_LAST_SEEN_THROTTLE_MS)
    );
  }

  return {
    user,
    permissions: getPermissionsForRole(user.role),
    sessionId: session.id,
    expiresAt: session.expiresAt.getTime(),
  };
}

/**
 * Reusable server-only authorization guard for Server Components, Server Actions, and API routes.
 */
export async function requireAdminSession(
  options: RequireAdminOptions = {}
): Promise<VerifiedAdminSession> {
  const session = await getVerifiedAdminSession(options);
  if (!session) {
    throw new AdminAuthError(
      "Authentication required. Please sign in as an active administrator.",
      401,
      "UNAUTHENTICATED"
    );
  }

  if (options.roles && options.roles.length > 0) {
    if (!hasAnyRole(session.user.role, options.roles)) {
      throw new AdminAuthError(
        "You do not have the required role to perform this action.",
        403,
        "FORBIDDEN"
      );
    }
  }

  if (options.permissions && options.permissions.length > 0) {
    if (!hasAllPermissions(session.user.role, options.permissions)) {
      throw new AdminAuthError(
        "Insufficient permissions to perform this operation.",
        403,
        "FORBIDDEN"
      );
    }
  }

  return session;
}

/**
 * Route-handler wrapper that enforces CSRF protection on state-changing requests,
 * validates HTTP-only session + Neon `AdminSession` + active `AdminUser` + RBAC permissions,
 * and returns structured JSON 401/403 responses without HTML redirects.
 */
export async function requireAdminApiSession(
  req: NextRequest,
  options: Omit<RequireAdminOptions, "tokenOverride"> = {}
): Promise<
  | { ok: true; session: VerifiedAdminSession }
  | { ok: false; response: NextResponse }
> {
  assertServerAuthGuardContext();

  if (!options.skipCsrf) {
    const csrf = validateCsrfRequest(req);
    if (!csrf.valid) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: "Request origin validation failed.",
            code: "CSRF_FAILED",
          },
          { status: 403 }
        ),
      };
    }
  }

  const tokenFromReq = req.cookies.get(ADMIN_SESSION_COOKIE_NAME)?.value ?? null;

  try {
    const session = await requireAdminSession({
      ...options,
      tokenOverride: tokenFromReq,
    });
    return { ok: true, session };
  } catch (err) {
    if (err instanceof AdminAuthError) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: err.message,
            code: err.code,
          },
          { status: err.status }
        ),
      };
    }

    return {
      ok: false,
      response: NextResponse.json(
        {
          success: false,
          error: "Authentication verification failed.",
          code: "UNAUTHENTICATED",
        },
        { status: 401 }
      ),
    };
  }
}

/**
 * Server Component guard for protected `/admin/*` pages.
 */
export async function requireAdminPageSession(
  options: Omit<RequireAdminOptions, "tokenOverride"> = {}
): Promise<VerifiedAdminSession> {
  try {
    return await requireAdminSession(options);
  } catch (err) {
    if (err instanceof AdminAuthError && err.status === 403) {
      redirect("/admin?error=forbidden");
    }
    redirect("/admin/login");
  }
}
