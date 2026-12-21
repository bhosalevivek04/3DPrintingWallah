import { PrinterManager } from "@/components/admin/printers/printer-manager";
import { requireAdminPageSession } from "@/lib/auth/admin-guard";

export default async function AdminPrintersPage() {
  const session = await requireAdminPageSession({ permissions: ["printers:read"] });
  return <PrinterManager canWrite={session.permissions.includes("printers:write")} />;
}
