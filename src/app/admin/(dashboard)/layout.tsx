import React from "react";
import { requireAdminPageSession } from "@/lib/auth/admin-guard";
import { AdminShell } from "@/components/admin/admin-shell";

export const dynamic = "force-dynamic";

export default async function ProtectedAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireAdminPageSession();
  return (
    <AdminShell adminUser={session.user} permissions={[...session.permissions]}>
      {children}
    </AdminShell>
  );
}
