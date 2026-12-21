import { NextRequest } from "next/server";
import { handleAdminLogout } from "@/lib/auth/auth-handlers";

export async function POST(req: NextRequest) {
  return handleAdminLogout(req);
}
