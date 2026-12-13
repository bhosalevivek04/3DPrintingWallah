import { NextRequest } from "next/server";
import { handleAdminUpdateOrderStatus } from "@/lib/admin/order-handlers";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ orderId: string }> }
) {
  const { orderId } = await context.params;
  return handleAdminUpdateOrderStatus(req, orderId);
}
