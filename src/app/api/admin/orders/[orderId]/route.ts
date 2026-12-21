import { NextRequest } from "next/server";
import { handleAdminGetOrder } from "@/lib/admin/order-handlers";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ orderId: string }> }
) {
  const { orderId } = await context.params;
  return handleAdminGetOrder(req, orderId);
}
