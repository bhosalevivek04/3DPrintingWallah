"use client";

import React, { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ShieldCheck, ArrowLeft, KeyRound, Loader2 } from "lucide-react";

function sanitizeNextPath(rawNext: string | null): string {
  if (!rawNext) return "/admin";
  if (rawNext.startsWith("/admin") && !rawNext.startsWith("//") && !rawNext.startsWith("/admin/login")) {
    return rawNext;
  }
  return "/admin";
}

function AdminLoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = sanitizeNextPath(searchParams.get("next"));

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!email.trim() || !email.includes("@")) {
      setErrorMessage("Please enter a valid administrator email address.");
      return;
    }

    if (!password) {
      setErrorMessage("Please enter your password.");
      return;
    }

    setIsSubmitting(true);

    try {
      const response = await fetch("/api/admin/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "same-origin",
        body: JSON.stringify({
          email: email.trim(),
          password,
        }),
      });

      const data = (await response.json()) as {
        success?: boolean;
        error?: string;
      };

      if (!response.ok || !data.success) {
        setErrorMessage(
          data.error || "Invalid email or password."
        );
        setIsSubmitting(false);
        return;
      }

      router.replace(nextPath);
      router.refresh();
    } catch {
      setErrorMessage("Unable to reach the authentication server. Please try again.");
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-stone-100/70 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-white border border-[var(--border)] shadow-lg p-8 flex flex-col gap-6">
        {/* Brand */}
        <div className="flex flex-col items-center text-center gap-2">
          <div className="h-12 w-12 rounded-2xl bg-[var(--primary)] text-white flex items-center justify-center font-bold text-base shadow-sm">
            NL
          </div>
          <h1 className="text-xl font-extrabold text-[var(--foreground)] tracking-tight">
            NewtronLabs Operations Sign-In
          </h1>
          <span className="text-xs text-[var(--muted-foreground)]">
            Workshop Management &amp; Logistics Portal
          </span>
        </div>

        {/* Security Status Notice */}
        <div className="p-3.5 rounded-2xl bg-blue-50/70 border border-blue-200 text-xs text-blue-950 leading-relaxed flex items-start gap-2.5">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--primary)] mt-0.5" />
          <div>
            Sign in with your provisioned administrator account. Roles and permissions are verified strictly on the server.
          </div>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="p-3 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-xs text-[var(--color-danger)] font-medium"
          >
            {errorMessage}
          </div>
        )}

        {/* Form */}
        <form onSubmit={handleSignIn} className="flex flex-col gap-4 text-xs">
          <div>
            <label
              htmlFor="admin-email"
              className="block font-bold text-stone-700 mb-1"
            >
              Administrator Email
            </label>
            <input
              id="admin-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@example.test"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--border)] bg-stone-50 font-medium text-xs focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-[var(--primary)]"
            />
          </div>

          <div>
            <label
              htmlFor="admin-password"
              className="block font-bold text-stone-700 mb-1"
            >
              Password
            </label>
            <input
              id="admin-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your administrator password"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--border)] bg-stone-50 font-medium text-xs focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-[var(--primary)]"
            />
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full mt-2 py-3 rounded-xl bg-[var(--primary)] text-white font-bold text-xs hover:bg-[var(--primary-hover)] transition-colors shadow-2xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Verifying Credentials...</span>
              </>
            ) : (
              <>
                <KeyRound className="h-4 w-4" />
                <span>Sign In to Dashboard</span>
              </>
            )}
          </button>
        </form>

        <div className="pt-2 border-t border-[var(--border)] flex items-center justify-between text-xs text-[var(--muted-foreground)]">
          <Link
            href="/"
            className="hover:text-[var(--foreground)] transition-colors flex items-center gap-1"
          >
            <ArrowLeft className="h-3 w-3" />
            <span>Return to Storefront</span>
          </Link>
          <span className="font-mono text-[10px]">RBAC Protected</span>
        </div>
      </div>
    </div>
  );
}

export default function AdminLoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-stone-100/70 flex items-center justify-center p-4 text-xs text-stone-500">
          Loading sign-in portal...
        </div>
      }
    >
      <AdminLoginForm />
    </Suspense>
  );
}
