import { NextRequest } from "next/server";
import { requestsStore } from "../route";
import { handlePublicCustomPrintTracking } from "@/lib/tracking/public-tracking-handlers";
import { prismaCustomPrintRepository, shouldUseMockData } from "@/lib/repositories";

export async function POST(req: NextRequest) {
  return handlePublicCustomPrintTracking(req, {
    async findRequest(reference) {
      if (!shouldUseMockData()) {
        return prismaCustomPrintRepository.getRequestForPublicTracking(reference);
      }
      const request = requestsStore.get(reference);
      return request
        ? {
            referenceId: request.referenceId,
            customerEmail: request.customer.email,
            status: request.status,
            createdAt: request.createdAt,
            updatedAt: request.updatedAt,
            estimatedQuotationHours: request.estimatedQuotationHours ?? 24,
          }
        : null;
    },
  });
}
