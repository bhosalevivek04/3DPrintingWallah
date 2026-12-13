import { AdminRole as PrismaAdminRole, Prisma, PrismaClient } from "@prisma/client";
import { getPrismaClient } from "@/lib/db/prisma";
import type { AdminRole } from "@/lib/auth/permissions";
import {
  RepositoryError,
  assertServerContext,
  throwSanitizedRepositoryError,
} from "./mappers";

export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const ACCOUNT_LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

export interface SafeAdminAccount {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
  avatarUrl?: string;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AdminAuthCredentialsRecord {
  user: SafeAdminAccount;
  passwordHash: string;
  failedLoginAttempts: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  passwordUpdatedAt: Date | null;
}

export interface PersistentAdminSessionRecord {
  id: string;
  adminId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
  lastSeenAt: Date;
}

export interface PersistentSessionLookupResult {
  session: PersistentAdminSessionRecord;
  user: SafeAdminAccount;
  passwordUpdatedAt: Date | null;
}

export interface FailedAttemptOutcome {
  failedLoginAttempts: number;
  lockedUntil: Date | null;
}

export interface AdminAuthStore {
  findByEmailWithHash(email: string): Promise<AdminAuthCredentialsRecord | null>;
  findById(id: string): Promise<SafeAdminAccount | null>;
  createSession(params: {
    adminId: string;
    tokenHash: string;
    expiresAt: Date;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<PersistentAdminSessionRecord>;
  findSessionByTokenHash(tokenHash: string): Promise<PersistentSessionLookupResult | null>;
  touchSessionLastSeen(
    sessionId: string,
    now: Date,
    minOlderThan: Date
  ): Promise<void>;
  revokeSessionByTokenHash(
    tokenHash: string,
    now?: Date
  ): Promise<{ revoked: boolean; adminId?: string; sessionId?: string }>;
  revokeAllSessionsForAdmin(adminId: string, now?: Date): Promise<number>;
  recordFailedLoginAttempt(
    adminId: string,
    params?: { now?: Date; maxAttempts?: number; lockoutDurationMs?: number }
  ): Promise<FailedAttemptOutcome>;
  recordSuccessfulLogin(adminId: string, now?: Date): Promise<void>;
  recordAuditEvent(params: {
    adminId: string;
    action: string;
    entityType: string;
    entityId: string;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}

function mapPrismaAdminRole(role: PrismaAdminRole): AdminRole {
  return role as AdminRole;
}

function mapSafeAdmin(row: {
  id: string;
  email: string;
  name: string;
  role: PrismaAdminRole;
  avatarUrl: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): SafeAdminAccount {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: mapPrismaAdminRole(row.role),
    avatarUrl: row.avatarUrl ?? undefined,
    isActive: row.isActive,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

/**
 * Server-only Prisma repository for persistent Neon AdminUser security,
 * AdminSession storage/revocation, and AuditLog events.
 * Never exposes passwordHash or tokenHash in SafeAdminAccount / API responses.
 */
export class PrismaAdminAuthRepository implements AdminAuthStore {
  private getClient(): PrismaClient {
    assertServerContext();
    const client = getPrismaClient();
    if (!client) {
      throw new RepositoryError(
        "Database connection is not configured for PrismaAdminAuthRepository.",
        "DATABASE_UNAVAILABLE"
      );
    }
    return client;
  }

  async findByEmailWithHash(
    email: string
  ): Promise<AdminAuthCredentialsRecord | null> {
    const client = this.getClient();
    const normalized = email.trim().toLowerCase();
    if (!normalized) return null;

    try {
      const row = await client.adminUser.findUnique({
        where: { email: normalized },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          avatarUrl: true,
          isActive: true,
          passwordHash: true,
          failedLoginAttempts: true,
          lockedUntil: true,
          lastLoginAt: true,
          passwordUpdatedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      if (!row) return null;

      return {
        user: mapSafeAdmin(row),
        passwordHash: row.passwordHash,
        failedLoginAttempts: row.failedLoginAttempts,
        lockedUntil: row.lockedUntil,
        lastLoginAt: row.lastLoginAt,
        passwordUpdatedAt: row.passwordUpdatedAt,
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "findAdminByEmailWithHash");
    }
  }

  async findById(id: string): Promise<SafeAdminAccount | null> {
    const client = this.getClient();
    const trimmed = id.trim();
    if (!trimmed) return null;

    try {
      const row = await client.adminUser.findUnique({
        where: { id: trimmed },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          avatarUrl: true,
          isActive: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      return row ? mapSafeAdmin(row) : null;
    } catch (error) {
      throwSanitizedRepositoryError(error, "findAdminById");
    }
  }

  async createSession(params: {
    adminId: string;
    tokenHash: string;
    expiresAt: Date;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<PersistentAdminSessionRecord> {
    const client = this.getClient();
    const now = new Date();

    try {
      // Opportunistically prune already-expired sessions for this admin
      await client.adminSession.deleteMany({
        where: {
          adminId: params.adminId,
          expiresAt: { lt: now },
        },
      });

      const created = await client.adminSession.create({
        data: {
          adminId: params.adminId,
          tokenHash: params.tokenHash,
          expiresAt: params.expiresAt,
          ipAddress: params.ipAddress?.slice(0, 128) ?? null,
          userAgent: params.userAgent?.slice(0, 512) ?? null,
          lastSeenAt: now,
        },
        select: {
          id: true,
          adminId: true,
          expiresAt: true,
          revokedAt: true,
          createdAt: true,
          lastSeenAt: true,
        },
      });

      return created;
    } catch (error) {
      throwSanitizedRepositoryError(error, "createAdminSession");
    }
  }

  async findSessionByTokenHash(
    tokenHash: string
  ): Promise<PersistentSessionLookupResult | null> {
    const client = this.getClient();
    const trimmed = tokenHash.trim();
    if (!trimmed) return null;

    try {
      const row = await client.adminSession.findUnique({
        where: { tokenHash: trimmed },
        select: {
          id: true,
          adminId: true,
          expiresAt: true,
          revokedAt: true,
          createdAt: true,
          lastSeenAt: true,
          admin: {
            select: {
              id: true,
              email: true,
              name: true,
              role: true,
              avatarUrl: true,
              isActive: true,
              passwordUpdatedAt: true,
              createdAt: true,
              updatedAt: true,
            },
          },
        },
      });

      if (!row || !row.admin) return null;

      return {
        session: {
          id: row.id,
          adminId: row.adminId,
          expiresAt: row.expiresAt,
          revokedAt: row.revokedAt,
          createdAt: row.createdAt,
          lastSeenAt: row.lastSeenAt,
        },
        user: mapSafeAdmin(row.admin),
        passwordUpdatedAt: row.admin.passwordUpdatedAt,
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "findSessionByTokenHash");
    }
  }

  async touchSessionLastSeen(
    sessionId: string,
    now: Date,
    minOlderThan: Date
  ): Promise<void> {
    const client = this.getClient();
    try {
      await client.adminSession.updateMany({
        where: {
          id: sessionId,
          revokedAt: null,
          lastSeenAt: { lt: minOlderThan },
        },
        data: {
          lastSeenAt: now,
        },
      });
    } catch (error) {
      console.warn(
        "[AdminSession] Non-fatal error updating lastSeenAt:",
        error instanceof Error ? error.message : "Unknown error"
      );
    }
  }

  async revokeSessionByTokenHash(
    tokenHash: string,
    now = new Date()
  ): Promise<{ revoked: boolean; adminId?: string; sessionId?: string }> {
    const client = this.getClient();
    const trimmed = tokenHash.trim();
    if (!trimmed) return { revoked: false };

    try {
      const existing = await client.adminSession.findUnique({
        where: { tokenHash: trimmed },
        select: { id: true, adminId: true, revokedAt: true },
      });

      if (!existing) return { revoked: false };

      if (!existing.revokedAt) {
        await client.adminSession.updateMany({
          where: { id: existing.id, revokedAt: null },
          data: { revokedAt: now },
        });
      }

      return {
        revoked: true,
        adminId: existing.adminId,
        sessionId: existing.id,
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "revokeSessionByTokenHash");
    }
  }

  async revokeAllSessionsForAdmin(adminId: string, now = new Date()): Promise<number> {
    const client = this.getClient();
    try {
      const result = await client.adminSession.updateMany({
        where: { adminId, revokedAt: null },
        data: { revokedAt: now },
      });
      return result.count;
    } catch (error) {
      throwSanitizedRepositoryError(error, "revokeAllSessionsForAdmin");
    }
  }

  /**
   * Atomically increments `failedLoginAttempts` in PostgreSQL and sets `lockedUntil`
   * when consecutive failures reach `maxAttempts`, preventing concurrent bypass races.
   */
  async recordFailedLoginAttempt(
    adminId: string,
    params: { now?: Date; maxAttempts?: number; lockoutDurationMs?: number } = {}
  ): Promise<FailedAttemptOutcome> {
    const client = this.getClient();
    const now = params.now ?? new Date();
    const maxAttempts = params.maxAttempts ?? MAX_FAILED_LOGIN_ATTEMPTS;
    const lockoutDurationMs = params.lockoutDurationMs ?? ACCOUNT_LOCKOUT_DURATION_MS;
    const nextLockedUntil = new Date(now.getTime() + lockoutDurationMs);

    try {
      const rows = await client.$queryRaw<
        Array<{ failedLoginAttempts: number; lockedUntil: Date | null }>
      >`
        UPDATE "admin_users"
        SET
          "failedLoginAttempts" = CASE
            WHEN "lockedUntil" IS NOT NULL AND "lockedUntil" <= ${now} THEN 1
            ELSE "failedLoginAttempts" + 1
          END,
          "lockedUntil" = CASE
            WHEN (
              CASE
                WHEN "lockedUntil" IS NOT NULL AND "lockedUntil" <= ${now} THEN 1
                ELSE "failedLoginAttempts" + 1
              END
            ) >= ${maxAttempts} THEN ${nextLockedUntil}
            ELSE NULL
          END,
          "updatedAt" = ${now}
        WHERE "id" = ${adminId}
        RETURNING "failedLoginAttempts", "lockedUntil"
      `;

      if (!rows || rows.length === 0) {
        return { failedLoginAttempts: 0, lockedUntil: null };
      }

      return {
        failedLoginAttempts: Number(rows[0].failedLoginAttempts),
        lockedUntil: rows[0].lockedUntil,
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "recordFailedLoginAttempt");
    }
  }

  async recordSuccessfulLogin(adminId: string, now = new Date()): Promise<void> {
    const client = this.getClient();
    try {
      await client.adminUser.update({
        where: { id: adminId },
        data: {
          failedLoginAttempts: 0,
          lockedUntil: null,
          lastLoginAt: now,
        },
      });
    } catch (error) {
      throwSanitizedRepositoryError(error, "recordSuccessfulLogin");
    }
  }

  async recordAuditEvent(params: {
    adminId: string;
    action: string;
    entityType: string;
    entityId: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const client = this.getClient();
    try {
      await client.auditLog.create({
        data: {
          adminId: params.adminId,
          action: params.action,
          entityType: params.entityType,
          entityId: params.entityId,
          metadata: params.metadata
            ? (params.metadata as Prisma.InputJsonValue)
            : undefined,
        },
      });
    } catch (error) {
      console.warn(
        "[AuditLog] Failed to record admin auth audit event:",
        error instanceof Error ? error.message : "Unknown error"
      );
    }
  }
}

export const prismaAdminAuthRepository = new PrismaAdminAuthRepository();
