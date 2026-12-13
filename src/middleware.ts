import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_SESSION_COOKIE_NAME,
  verifySessionToken,
} from "@/lib/auth/session";

const PUBLIC_ADMIN_AUTH_API_PATHS = new Set([
  "/api/admin/auth/login",
  "/api/admin/auth/logout",
]);

function isSafeRedirectTarget(path: string): boolean {
  return path.startsWith("/admin") && !path.startsWith("//");
}

export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  // 1. Protect /api/admin/* (never redirect API calls to HTML pages)
  if (pathname.startsWith("/api/admin")) {
    if (PUBLIC_ADMIN_AUTH_API_PATHS.has(pathname)) {
      return NextResponse.next();
    }

    const token = req.cookies.get(ADMIN_SESSION_COOKIE_NAME)?.value;
    const payload = await verifySessionToken(token);
    if (!payload) {
      return NextResponse.json(
        {
          success: false,
          error: "Authentication required.",
          code: "UNAUTHENTICATED",
        },
        {
          status: 401,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    return NextResponse.next();
  }

  // 2. Protect /admin/* pages (redirect unauthenticated requests to /admin/login)
  if (pathname.startsWith("/admin")) {
    if (pathname === "/admin/login" || pathname.startsWith("/admin/login/")) {
      return NextResponse.next();
    }

    const token = req.cookies.get(ADMIN_SESSION_COOKIE_NAME)?.value;
    const payload = await verifySessionToken(token);
    if (!payload) {
      const loginUrl = new URL("/admin/login", req.url);
      const requested = `${pathname}${search || ""}`;
      if (isSafeRedirectTarget(requested) && requested !== "/admin/login") {
        loginUrl.searchParams.set("next", requested);
      }
      return NextResponse.redirect(loginUrl);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*", "/api/admin/:path*"],
};
