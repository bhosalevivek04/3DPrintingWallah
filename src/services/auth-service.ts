import type { AdminPermission, AdminRole } from "@/lib/auth/permissions";
import { hasPermission } from "@/lib/auth/permissions";

export type { AdminRole, AdminPermission };

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
  avatarUrl?: string;
}

export interface AdminSession {
  user: AdminUser;
  permissions: readonly AdminPermission[];
  expiresAt: number;
}

/**
 * Client-side session helper backed strictly by HTTP-only server endpoints.
 * Never reads or stores authentication authority in sessionStorage or localStorage.
 */
class AuthService {
  async getCurrentSession(): Promise<AdminSession | null> {
    if (typeof window === "undefined") return null;

    try {
      const response = await fetch("/api/admin/auth/session", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });

      if (!response.ok) return null;
      const data = (await response.json()) as {
        authenticated?: boolean;
        user?: AdminUser;
        permissions?: readonly AdminPermission[];
        expiresAt?: number;
      };

      if (!data.authenticated || !data.user || typeof data.expiresAt !== "number") {
        return null;
      }

      return {
        user: data.user,
        permissions: data.permissions ?? [],
        expiresAt: data.expiresAt,
      };
    } catch {
      return null;
    }
  }

  async logout(): Promise<void> {
    if (typeof window === "undefined") return;
    await fetch("/api/admin/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
  }

  hasPermission(role: AdminRole, permission: AdminPermission): boolean {
    return hasPermission(role, permission);
  }
}

export const authService = new AuthService();
