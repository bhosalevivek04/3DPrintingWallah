import { NextRequest } from "next/server";
import { handleGetAdminSession } from "@/lib/auth/auth-handlers";

export async function GET(req: NextRequest) {
  return handleGetAdminSession(req);
}
