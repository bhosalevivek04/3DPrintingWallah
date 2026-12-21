import { NextRequest } from "next/server";
import { handleAdminModelFileDownload } from "@/lib/storage/r2-handlers";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ referenceId: string }> }
) {
  const { referenceId } = await context.params;
  return handleAdminModelFileDownload(req, referenceId);
}
