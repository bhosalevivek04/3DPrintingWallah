/**
 * Authoritative Server-Side RBAC Permission Matrix for Admin Users.
 * Role values align 1:1 with the Prisma `AdminRole` enum.
 */

export type AdminRole =
  | "SUPER_ADMIN"
  | "WORKSHOP_LEAD"
  | "SLICING_TECH"
  | "SUPPORT"
  | "BILLING";

export type AdminPermission =
  | "catalogue:read"
  | "catalogue:write"
  | "categories:write"
  | "printers:read"
  | "printers:write"
  | "inventory:read"
  | "inventory:write"
  | "orders:read"
  | "orders:write"
  | "orders:payment"
  | "custom_prints:read"
  | "custom_prints:write"
  | "enquiries:read"
  | "enquiries:write"
  | "quotations:read"
  | "quotations:write"
  | "tracking:write"
  | "reviews:moderate"
  | "customers:read"
  | "analytics:read"
  | "settings:read"
  | "settings:write"
  | "admin_users:manage";

const ALL_PERMISSIONS: readonly AdminPermission[] = [
  "catalogue:read",
  "printers:read",
  "printers:write",
  "catalogue:write",
  "categories:write",
  "inventory:read",
  "inventory:write",
  "orders:read",
  "orders:write",
  "orders:payment",
  "custom_prints:read",
  "custom_prints:write",
  "enquiries:read",
  "enquiries:write",
  "quotations:read",
  "quotations:write",
  "tracking:write",
  "reviews:moderate",
  "customers:read",
  "analytics:read",
  "settings:read",
  "settings:write",
  "admin_users:manage",
];

export const ROLE_PERMISSIONS: Record<AdminRole, readonly AdminPermission[]> = {
  SUPER_ADMIN: ALL_PERMISSIONS,
  WORKSHOP_LEAD: [
    "printers:read",
    "printers:write",
    "catalogue:read",
    "catalogue:write",
    "categories:write",
    "inventory:read",
    "inventory:write",
    "orders:read",
    "orders:write",
    "custom_prints:read",
    "custom_prints:write",
    "enquiries:read",
    "enquiries:write",
    "quotations:read",
    "quotations:write",
    "tracking:write",
    "reviews:moderate",
    "customers:read",
    "analytics:read",
    "settings:read",
  ],
  SLICING_TECH: [
    "printers:read",
    "catalogue:read",
    "inventory:read",
    "inventory:write",
    "orders:read",
    "orders:write",
    "custom_prints:read",
    "custom_prints:write",
    "quotations:read",
    "tracking:write",
  ],
  SUPPORT: [
    "catalogue:read",
    "orders:read",
    "custom_prints:read",
    "enquiries:read",
    "enquiries:write",
    "reviews:moderate",
    "customers:read",
    "tracking:write",
  ],
  BILLING: [
    "orders:read",
    "orders:payment",
    "quotations:read",
    "quotations:write",
    "customers:read",
    "analytics:read",
  ],
};

export const ROLE_LABELS: Record<AdminRole, string> = {
  SUPER_ADMIN: "Super Admin",
  WORKSHOP_LEAD: "Workshop Lead",
  SLICING_TECH: "Slicing Technician",
  SUPPORT: "Customer Support",
  BILLING: "Billing & Finance",
};

export const VALID_ADMIN_ROLES = new Set<AdminRole>([
  "SUPER_ADMIN",
  "WORKSHOP_LEAD",
  "SLICING_TECH",
  "SUPPORT",
  "BILLING",
]);

export function getPermissionsForRole(role: AdminRole): readonly AdminPermission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(role: AdminRole, permission: AdminPermission): boolean {
  return getPermissionsForRole(role).includes(permission);
}

export function hasAllPermissions(
  role: AdminRole,
  required: readonly AdminPermission[]
): boolean {
  if (required.length === 0) return true;
  const granted = getPermissionsForRole(role);
  return required.every((perm) => granted.includes(perm));
}

export function hasAnyRole(role: AdminRole, allowedRoles: readonly AdminRole[]): boolean {
  if (allowedRoles.length === 0) return true;
  return allowedRoles.includes(role);
}
