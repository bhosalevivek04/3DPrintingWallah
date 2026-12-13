import { NextRequest } from "next/server";
import { handleAdminLogin } from "@/lib/auth/auth-handlers";

export async function POST(req: NextRequest) {
  return handleAdminLogin(req);
}
