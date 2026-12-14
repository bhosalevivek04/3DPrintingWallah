import { NextRequest } from "next/server";
import { saveAdminPrinter } from "@/lib/admin/printer-handlers";

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return saveAdminPrinter(req, (await context.params).id);
}
