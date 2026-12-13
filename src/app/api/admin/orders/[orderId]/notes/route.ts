import { NextRequest } from "next/server";
import { handleAdminAddOrderNote } from "@/lib/admin/order-handlers";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ orderId: string }> }
) {
  const { orderId } = await context.params;
  return handleAdminAddOrderNote(req, orderId);
}
