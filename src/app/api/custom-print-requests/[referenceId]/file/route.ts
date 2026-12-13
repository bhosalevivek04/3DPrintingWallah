import { NextRequest } from "next/server";
import { handleCustomerModelFileDownload } from "@/lib/storage/r2-handlers";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ referenceId: string }> }
) {
  const { referenceId } = await context.params;
  return handleCustomerModelFileDownload(req, referenceId);
}
