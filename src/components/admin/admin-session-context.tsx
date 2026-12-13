"use client";

import React, { createContext, useContext, useMemo } from "react";
import type { SafeAdminAccount } from "@/lib/repositories/admin-auth-repository";
import {
  getPermissionsForRole,
  type AdminPermission,
} from "@/lib/auth/permissions";

interface AdminSessionContextValue {
  user: SafeAdminAccount;
  permissions: readonly AdminPermission[];
  hasPermission: (permission: AdminPermission) => boolean;
}

const AdminSessionContext = createContext<AdminSessionContextValue | null>(null);

export function AdminSessionProvider({
  user,
  permissions,
  children,
}: {
  user: SafeAdminAccount;
  permissions?: readonly AdminPermission[];
  children: React.ReactNode;
}) {
  const value = useMemo<AdminSessionContextValue>(() => {
    const resolvedPermissions = permissions ?? getPermissionsForRole(user.role);
    return {
      user,
      permissions: resolvedPermissions,
      hasPermission: (perm: AdminPermission) => resolvedPermissions.includes(perm),
    };
  }, [user, permissions]);

  return (
    <AdminSessionContext.Provider value={value}>
      {children}
    </AdminSessionContext.Provider>
  );
}

export function useAdminSession(): AdminSessionContextValue | null {
  return useContext(AdminSessionContext);
}
