"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { AlertCircle, CalendarClock, Loader2, Package, Search, Truck } from "lucide-react";

type PublicOrderTracking = {
  reference: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  estimatedReviewHours: number;
  shipment: {
    courierName: string | null;
    trackingNumber: string | null;
    dispatchDate: number | null;
    estimatedDeliveryDate: number | null;
  } | null;
};

type PublicCustomPrintTracking = {
  reference: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  estimatedQuotationHours: number;
};

const GENERIC_ERROR = "We couldn't verify those tracking details. Check the reference and registered email, then try again.";

function formatDate(value: number | null | undefined): string {
  if (!value) return "Not available";
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(value);
}

export function TrackOrderForm() {
  const searchParams = useSearchParams();
  const [reference, setReference] = useState(() => searchParams?.get("ref") ?? "");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [order, setOrder] = useState<PublicOrderTracking | null>(null);
  const [customPrint, setCustomPrint] = useState<PublicCustomPrintTracking | null>(null);

  const performSearch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLoading(true);
    setError(null);
    setOrder(null);
    setCustomPrint(null);

    const normalizedReference = reference.trim().toUpperCase();
    const isOrder = normalizedReference.startsWith("NWL-ORD-");
    const isCustomPrint = normalizedReference.startsWith("NWL-REQ-");
    if (!isOrder && !isCustomPrint) {
      setError(GENERIC_ERROR);
      setLoading(false);
      return;
    }

    try {
      const response = await fetch(
        isOrder ? "/api/order-requests/track" : "/api/custom-print-requests/track",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ reference: normalizedReference, email: email.trim() }),
        }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        setError(response.status === 429
          ? "Too many attempts. Please wait before trying again."
          : GENERIC_ERROR);
        return;
      }
      if (isOrder) setOrder(data.order as PublicOrderTracking);
      else setCustomPrint(data.request as PublicCustomPrintTracking);
    } catch {
      setError("Tracking is temporarily unavailable. Please try again shortly.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={performSearch} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <label className="flex flex-col gap-1.5 text-xs font-semibold text-[var(--foreground)]">
          Order or request reference
          <input
            id="order-reference"
            type="text"
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            placeholder="NWL-ORD-… or NWL-REQ-…"
            autoComplete="off"
            maxLength={80}
            required
            className="w-full rounded-xl border border-[var(--border)] bg-white px-3.5 py-3 text-sm font-normal placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
          />
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-semibold text-[var(--foreground)]">
          Email used for the request
          <input
            id="tracking-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.test"
            autoComplete="email"
            maxLength={254}
            required
            className="w-full rounded-xl border border-[var(--border)] bg-white px-3.5 py-3 text-sm font-normal placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
          />
        </label>
        <button
          type="submit"
          disabled={loading}
          className="mt-auto inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-6 py-3 text-sm font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-60"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          <span>{loading ? "Checking…" : "Track"}</span>
        </button>
      </form>

      {error && (
        <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {order && (
        <section aria-live="polite" className="flex flex-col gap-5 rounded-2xl border border-[var(--border)] bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
            <div>
              <span className="text-xs text-[var(--muted-foreground)]">Order reference</span>
              <h2 className="font-mono text-lg font-bold text-[var(--foreground)]">{order.reference}</h2>
            </div>
            <span className="rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-bold text-[var(--primary)]">{order.status}</span>
          </div>
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <div className="flex items-center gap-2 rounded-xl bg-stone-50 p-3">
              <Package className="h-4 w-4 text-[var(--primary)]" />
              <span>Submitted {formatDate(order.createdAt)}</span>
            </div>
            <div className="flex items-center gap-2 rounded-xl bg-stone-50 p-3">
              <CalendarClock className="h-4 w-4 text-[var(--primary)]" />
              <span>Last updated {formatDate(order.updatedAt)}</span>
            </div>
          </div>
          {order.shipment && (
            <div className="flex flex-col gap-2 rounded-xl border border-stone-200 bg-stone-50 p-4 text-sm">
              <h3 className="flex items-center gap-2 font-bold"><Truck className="h-4 w-4" />Shipment</h3>
              {order.shipment.courierName && <p>Courier: {order.shipment.courierName}</p>}
              {order.shipment.trackingNumber && <p>Tracking number: <span className="font-mono">{order.shipment.trackingNumber}</span></p>}
              {order.shipment.dispatchDate && <p>Dispatched: {formatDate(order.shipment.dispatchDate)}</p>}
              {order.shipment.estimatedDeliveryDate && <p>Estimated delivery: {formatDate(order.shipment.estimatedDeliveryDate)}</p>}
            </div>
          )}
        </section>
      )}

      {customPrint && (
        <section aria-live="polite" className="flex flex-col gap-4 rounded-2xl border border-[var(--border)] bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
            <div>
              <span className="text-xs text-[var(--muted-foreground)]">Custom print request</span>
              <h2 className="font-mono text-lg font-bold text-[var(--foreground)]">{customPrint.reference}</h2>
            </div>
            <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-bold text-amber-900">{customPrint.status}</span>
          </div>
          <p className="text-sm text-[var(--muted-foreground)]">Submitted {formatDate(customPrint.createdAt)} · Updated {formatDate(customPrint.updatedAt)}</p>
        </section>
      )}
    </div>
  );
}
