import { NextRequest } from "next/server";
import { handleAdminListOrders } from "@/lib/admin/order-handlers";

export async function GET(req: NextRequest) {
  return handleAdminListOrders(req);
}
