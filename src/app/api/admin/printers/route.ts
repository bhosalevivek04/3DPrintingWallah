import { NextRequest } from "next/server";
import { listAdminPrinters, saveAdminPrinter } from "@/lib/admin/printer-handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return listAdminPrinters(req);
}

export async function POST(req: NextRequest) {
  return saveAdminPrinter(req, undefined);
}
