import { NextRequest } from "next/server";
import { ordersStore } from "../route";
import { handlePublicOrderTracking } from "@/lib/tracking/public-tracking-handlers";
import { prismaOrderRepository, shouldUseMockData } from "@/lib/repositories";

export async function POST(req: NextRequest) {
  return handlePublicOrderTracking(req, {
    async findOrder(reference) {
      if (!shouldUseMockData()) {
        return prismaOrderRepository.getOrderForPublicTracking(reference);
      }
      const order = ordersStore.get(reference);
      return order
        ? {
            orderId: order.orderId,
            customerEmail: order.customer.email,
            status: order.status,
            createdAt: order.createdAt,
            updatedAt: order.updatedAt,
            estimatedReviewHours: order.estimatedReviewHours,
            tracking: order.trackingNumber
              ? {
                  courierName: order.courierName ?? null,
                  trackingNumber: order.trackingNumber,
                  dispatchDate: order.dispatchDate ?? null,
                  estimatedDeliveryDate: order.estimatedDeliveryDate ?? null,
                }
              : null,
          }
        : null;
    },
  });
}
