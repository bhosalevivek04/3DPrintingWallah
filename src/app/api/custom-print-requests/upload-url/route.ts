import { NextRequest } from "next/server";
import { handleRequestModelUploadUrl } from "@/lib/storage/r2-handlers";

export async function POST(req: NextRequest) {
  return handleRequestModelUploadUrl(req);
}
