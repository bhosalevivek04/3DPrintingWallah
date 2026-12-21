"use client";

import React, { useState, useEffect, useCallback, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import {
  addAdminOrderNote,
  fetchAdminOrderDetail,
  fetchAdminOrders,
  updateAdminOrderPayment,
  updateAdminOrderStatus,
} from "@/lib/api/admin-orders-client";
import type { AdminOrderAuditEntry } from "@/lib/admin/order-handlers";
import { useAdminSession } from "@/components/admin/admin-session-context";
import type { OrderRequest, OrderRequestStatus, PaymentStatus } from "@/types/order";
import { AdminStatusBadge } from "@/components/admin/admin-status-badge";
import {
  Search,
  CheckCircle2,
  X,
  MessageSquare,
  User,
  MapPin,
  ExternalLink,
  Send,
  History,
  Loader2,
  Lock,
  IndianRupee,
} from "lucide-react";

const ALL_12_STATUSES: OrderRequestStatus[] = [
  "Request Submitted",
  "Under Review",
  "Awaiting Customer Confirmation",
  "Quotation Sent",
  "Awaiting Payment",
  "Payment Confirmed",
  "Processing / In Production",
  "Quality Check",
  "Ready for Dispatch",
  "Shipped",
  "Delivered",
  "Cancelled",
];

const ALL_PAYMENT_STATUSES: PaymentStatus[] = [
  "Unpaid",
  "Awaiting Payment",
  "Partially Paid",
  "Payment Confirmed",
  "Refunded",
];

function AdminOrdersContent() {
  const searchParams = useSearchParams();
  const refParam = searchParams.get("ref");
  const adminSession = useAdminSession();

  const canWriteOrders = adminSession?.hasPermission("orders:write") ?? false;
  const canManagePayments = adminSession?.hasPermission("orders:payment") ?? false;

  const [orders, setOrders] = useState<OrderRequest[]>([]);
  const [totalOrders, setTotalOrders] = useState(0);
  const [confirmedRevenue, setConfirmedRevenue] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("All");
  const [paymentFilter, setPaymentFilter] = useState<string>("All");
  const [selectedOrder, setSelectedOrder] = useState<OrderRequest | null>(null);
  const [auditLogs, setAuditLogs] = useState<AdminOrderAuditEntry[]>([]);

  // Status Change State
  const [newStatus, setNewStatus] = useState<OrderRequestStatus>("Under Review");
  const [statusChangeNote, setStatusChangeNote] = useState("");

  // Payment Status State
  const [newPaymentStatus, setNewPaymentStatus] =
    useState<PaymentStatus>("Payment Confirmed");
  const [paymentMethod, setPaymentMethod] = useState("UPI");
  const [paymentRef, setPaymentRef] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentIdempotencyKey, setPaymentIdempotencyKey] = useState("");
  const [paymentNote, setPaymentNote] = useState("");

  // Internal Note State
  const [newInternalNote, setNewInternalNote] = useState("");

  // Feedback banners
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const syncDrawerControls = (order: OrderRequest) => {
    setSelectedOrder(order);
    setNewStatus(order.status);
    setNewPaymentStatus(order.paymentStatus || "Unpaid");
    setPaymentAmount(order.paymentStatus === "Partially Paid" ? "" : String(order.grandTotal ?? order.estimatedSubtotal));
    setPaymentIdempotencyKey("");
  };

  const loadOrderDetail = useCallback(async (orderId: string) => {
    try {
      const detail = await fetchAdminOrderDetail(orderId);
      syncDrawerControls(detail.order);
      setAuditLogs(detail.auditLogs ?? []);
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Failed to load detailed order history."
      );
    }
  }, []);

  const loadOrders = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const res = await fetchAdminOrders({ pageSize: 100 });
      setOrders(res.orders);
      setTotalOrders(res.summary.totalCount);
      setConfirmedRevenue(res.summary.confirmedRevenue);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "Failed to load order requests from the admin API."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchAdminOrders({ pageSize: 100 })
      .then((res) => {
        if (cancelled) return;
        setOrders(res.orders);
        setTotalOrders(res.summary.totalCount);
        setConfirmedRevenue(res.summary.confirmedRevenue);
        setLoadError(null);
        if (refParam) {
          const found = res.orders.find(
            (o) => o.orderId.toLowerCase() === refParam.toLowerCase()
          );
          if (found) {
            syncDrawerControls(found);
            void fetchAdminOrderDetail(found.orderId)
              .then((detail) => {
                if (!cancelled) {
                  syncDrawerControls(detail.order);
                  setAuditLogs(detail.auditLogs ?? []);
                }
              })
              .catch(() => {});
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(
            err instanceof Error
              ? err.message
              : "Failed to load order requests from the admin API."
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [refParam]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setActionError(null);
    setTimeout(() => setToastMessage(null), 4500);
  };

  const handleSelectOrder = (ord: OrderRequest) => {
    syncDrawerControls(ord);
    setAuditLogs([]);
    setActionError(null);
    void loadOrderDetail(ord.orderId);
  };

  // Client-side filter over loaded Neon records
  const filtered = orders.filter((o) => {
    const q = search.toLowerCase().trim();
    const matchSearch =
      !q ||
      o.orderId.toLowerCase().includes(q) ||
      o.customer.fullName.toLowerCase().includes(q) ||
      o.customer.email.toLowerCase().includes(q) ||
      o.customer.phone.toLowerCase().includes(q);

    const matchStatus = statusFilter === "All" || o.status === statusFilter;
    const matchPayment =
      paymentFilter === "All" || (o.paymentStatus || "Unpaid") === paymentFilter;

    return matchSearch && matchStatus && matchPayment;
  });

  const handleUpdateStatus = async () => {
    if (!selectedOrder || !canWriteOrders || isMutating) return;
    try {
      setIsMutating(true);
      setActionError(null);
      const updated = await updateAdminOrderStatus(selectedOrder.orderId, {
        status: newStatus,
        note: statusChangeNote.trim() || undefined,
      });
      syncDrawerControls(updated);
      setOrders((prev) =>
        prev.map((o) => (o.orderId === updated.orderId ? updated : o))
      );
      setStatusChangeNote("");
      await loadOrderDetail(updated.orderId);
      showToast(`Order status updated to "${updated.status}" in Neon.`);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to update order status."
      );
    } finally {
      setIsMutating(false);
    }
  };

  const handleUpdatePayment = async () => {
    if (!selectedOrder || !canManagePayments || isMutating) return;
    try {
      setIsMutating(true);
      setActionError(null);
      const idempotencyKey = paymentIdempotencyKey || crypto.randomUUID();
      setPaymentIdempotencyKey(idempotencyKey);
      const updated = await updateAdminOrderPayment(selectedOrder.orderId, {
        paymentStatus: newPaymentStatus,
        method: paymentMethod.trim() || undefined,
        transactionRef: paymentRef.trim() || undefined,
        amount: Number(paymentAmount),
        idempotencyKey,
        note: paymentNote.trim() || undefined,
      });
      syncDrawerControls(updated);
      setOrders((prev) =>
        prev.map((o) => (o.orderId === updated.orderId ? updated : o))
      );
      setPaymentNote("");
      setPaymentRef("");
      setPaymentIdempotencyKey("");
      await Promise.all([loadOrders(), loadOrderDetail(updated.orderId)]);
      showToast(`Payment status updated to "${updated.paymentStatus}".`);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to update payment status."
      );
    } finally {
      setIsMutating(false);
    }
  };

  const handleAddNote = async () => {
    if (!selectedOrder || !newInternalNote.trim() || !canWriteOrders || isMutating) {
      return;
    }
    try {
      setIsMutating(true);
      setActionError(null);
      const updated = await addAdminOrderNote(
        selectedOrder.orderId,
        newInternalNote.trim()
      );
      syncDrawerControls(updated);
      setOrders((prev) =>
        prev.map((o) => (o.orderId === updated.orderId ? updated : o))
      );
      setNewInternalNote("");
      await loadOrderDetail(updated.orderId);
      showToast("Internal note saved to Neon.");
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to add internal note."
      );
    } finally {
      setIsMutating(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {toastMessage && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800 flex items-center justify-between shadow-2xs animate-in fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <span>{toastMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {(loadError || actionError) && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800 flex items-center justify-between shadow-2xs"
        >
          <span>{actionError || loadError}</span>
          <div className="flex items-center gap-2">
            {loadError && (
              <button
                type="button"
                onClick={loadOrders}
                className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-rose-700 hover:bg-rose-100 cursor-pointer"
              >
                Retry
              </button>
            )}
            {actionError && (
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="p-1 text-rose-700 hover:text-rose-900 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[var(--border)]">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--foreground)]">
            Order Requests Management
          </h1>
          <p className="text-xs sm:text-sm text-[var(--muted-foreground)] mt-0.5">
            Review customer order enquiries, verify workshop fabrication stages, and manage confirmed payments.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-stone-600 bg-stone-100 px-3 py-1.5 rounded-xl">
            Total Requests: {totalOrders}
          </span>
          <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-xl">
            <IndianRupee className="h-3.5 w-3.5" />
            Confirmed Revenue: ₹{confirmedRevenue.toLocaleString("en-IN")}
          </span>
        </div>
      </div>

      {/* Search & Filters */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
        <div className="md:col-span-6 relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-stone-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by Order ID (NWL-ORD-...), Customer Name, Email, or Phone..."
            className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-[var(--border)] bg-white text-xs font-medium text-[var(--foreground)] placeholder:text-stone-400 focus:outline-hidden focus:ring-2 focus:ring-blue-100"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="md:col-span-3">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-[var(--border)] bg-white text-xs font-semibold text-stone-700 focus:outline-hidden cursor-pointer"
          >
            <option value="All">All Order Statuses ({orders.length})</option>
            {ALL_12_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-3">
          <select
            value={paymentFilter}
            onChange={(e) => setPaymentFilter(e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-[var(--border)] bg-white text-xs font-semibold text-stone-700 focus:outline-hidden cursor-pointer"
          >
            <option value="All">All Payment Statuses</option>
            {ALL_PAYMENT_STATUSES.map((ps) => (
              <option key={ps} value={ps}>
                {ps}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Orders Table & Detail Drawer Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className={selectedOrder ? "lg:col-span-7" : "lg:col-span-12"}>
          <div className="rounded-2xl border border-[var(--border)] bg-white overflow-hidden shadow-2xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-stone-50 border-b border-[var(--border)] text-[11px] font-bold text-stone-600 uppercase tracking-wider">
                    <th className="py-3 px-4">Order ID & Date</th>
                    <th className="py-3 px-4">Customer Details</th>
                    <th className="py-3 px-4">Items / Qty</th>
                    <th className="py-3 px-4">Est. Amount</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Payment</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {isLoading ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="py-12 text-center text-xs text-[var(--muted-foreground)]"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Loading order requests from Neon...
                        </span>
                      </td>
                    </tr>
                  ) : filtered.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="py-12 text-center text-xs text-[var(--muted-foreground)]"
                      >
                        No order requests found matching your filter.
                      </td>
                    </tr>
                  ) : (
                    filtered.map((ord) => {
                      const isSelected = selectedOrder?.orderId === ord.orderId;
                      return (
                        <tr
                          key={ord.orderId}
                          onClick={() => handleSelectOrder(ord)}
                          className={`hover:bg-blue-50/40 cursor-pointer transition-colors ${
                            isSelected ? "bg-blue-50/70" : ""
                          }`}
                        >
                          <td className="py-3.5 px-4 font-mono font-bold text-[var(--foreground)]">
                            <div>{ord.orderId}</div>
                            <span className="text-[10px] text-stone-400 font-sans block">
                              {new Date(ord.createdAt).toLocaleDateString([], {
                                month: "short",
                                day: "numeric",
                                year: "numeric",
                              })}
                            </span>
                          </td>

                          <td className="py-3.5 px-4">
                            <strong className="block text-[var(--foreground)]">
                              {ord.customer.fullName}
                            </strong>
                            <span className="text-[11px] text-[var(--muted-foreground)] block truncate max-w-[140px]">
                              {ord.customer.email}
                            </span>
                            <span className="text-[10px] text-stone-400">
                              {ord.customer.phone}
                            </span>
                          </td>

                          <td className="py-3.5 px-4">
                            <span className="font-semibold text-[var(--foreground)]">
                              {ord.totalQuantity} unit(s)
                            </span>
                            <span className="text-[10px] text-stone-400 block truncate max-w-[120px]">
                              {ord.items[0]?.name || "Custom Items"}
                              {ord.items.length > 1
                                ? ` +${ord.items.length - 1} more`
                                : ""}
                            </span>
                          </td>

                          <td className="py-3.5 px-4">
                            <span className="font-extrabold text-[var(--foreground)]">
                              ₹
                              {(ord.grandTotal || ord.estimatedSubtotal).toLocaleString(
                                "en-IN"
                              )}
                            </span>
                            <span className="text-[10px] text-stone-400 block">
                              {ord.shippingFee ? "Incl. Shipping" : "Excl. Shipping"}
                            </span>
                          </td>

                          <td className="py-3.5 px-4">
                            <AdminStatusBadge status={ord.status} size="sm" />
                          </td>

                          <td className="py-3.5 px-4">
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                ord.paymentStatus === "Payment Confirmed"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : ord.paymentStatus === "Awaiting Payment" ||
                                    ord.paymentStatus === "Partially Paid"
                                  ? "bg-amber-100 text-amber-800"
                                  : ord.paymentStatus === "Refunded"
                                  ? "bg-rose-100 text-rose-800"
                                  : "bg-stone-100 text-stone-600"
                              }`}
                            >
                              {ord.paymentStatus || "Unpaid"}
                            </span>
                          </td>

                          <td className="py-3.5 px-4 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectOrder(ord);
                              }}
                              className="px-2.5 py-1 rounded-lg border border-[var(--border)] text-xs font-semibold hover:bg-stone-100 cursor-pointer"
                            >
                              Details &rarr;
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="p-3 bg-stone-50 border-t border-[var(--border)] flex items-center justify-between text-xs text-stone-500">
              <span>
                Showing {filtered.length} of {orders.length} requests
              </span>
              <span className="text-[11px] text-stone-400">
                Click any row to open management drawer
              </span>
            </div>
          </div>
        </div>

        {/* Order Details Drawer / Panel */}
        {selectedOrder && (
          <div className="lg:col-span-5 rounded-2xl border border-[var(--border)] bg-white p-5 shadow-lg flex flex-col gap-5 sticky top-20 animate-in fade-in slide-in-from-right duration-200">
            <div className="flex items-start justify-between pb-4 border-b border-[var(--border)]">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--muted-foreground)]">
                  Order Management Inspector
                </span>
                <h2 className="text-xl font-extrabold font-mono text-[var(--foreground)] mt-0.5">
                  {selectedOrder.orderId}
                </h2>
                <div className="flex items-center gap-2 mt-1.5">
                  <AdminStatusBadge status={selectedOrder.status} size="sm" />
                  <span className="text-[11px] text-stone-400">
                    Logged {new Date(selectedOrder.createdAt).toLocaleDateString()}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1">
                <Link
                  href={`/track-order?ref=${selectedOrder.orderId}`}
                  target="_blank"
                  className="p-1.5 rounded-lg text-stone-400 hover:text-[var(--primary)] hover:bg-stone-100"
                  title="Preview customer tracking view"
                >
                  <ExternalLink className="h-4 w-4" />
                </Link>
                <button
                  type="button"
                  onClick={() => setSelectedOrder(null)}
                  className="p-1.5 rounded-lg text-stone-400 hover:text-stone-600 hover:bg-stone-100 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* 1. Customer & Delivery Snapshot */}
            <div className="p-3.5 rounded-xl bg-stone-50/80 border border-[var(--border)] flex flex-col gap-2 text-xs">
              <div className="flex items-center justify-between font-bold text-stone-700">
                <span className="flex items-center gap-1.5">
                  <User className="h-3.5 w-3.5 text-stone-400" />
                  <span>Customer &amp; Delivery Snapshot</span>
                </span>
                <span className="text-[10px] bg-stone-200/80 px-2 py-0.5 rounded-sm uppercase">
                  Via {selectedOrder.customer.preferredContactMethod}
                </span>
              </div>
              <div className="space-y-0.5 pt-1">
                <strong className="block text-sm text-[var(--foreground)]">
                  {selectedOrder.customer.fullName}
                  {selectedOrder.customer.company &&
                    ` (${selectedOrder.customer.company})`}
                </strong>
                <div className="text-stone-600">
                  <a
                    href={`mailto:${selectedOrder.customer.email}`}
                    className="text-blue-600 hover:underline"
                  >
                    {selectedOrder.customer.email}
                  </a>{" "}
                  •{" "}
                  <a
                    href={`tel:${selectedOrder.customer.phone}`}
                    className="text-stone-700 font-mono"
                  >
                    {selectedOrder.customer.phone}
                  </a>
                </div>
                <div className="text-stone-500 flex items-start gap-1 pt-1">
                  <MapPin className="h-3.5 w-3.5 shrink-0 mt-0.5 text-stone-400" />
                  <span>
                    {selectedOrder.customer.deliveryAddress},{" "}
                    {selectedOrder.customer.city}, {selectedOrder.customer.state} -{" "}
                    {selectedOrder.customer.pinCode}
                  </span>
                </div>
                {selectedOrder.customer.instructions && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2 mt-2">
                    <strong>Instructions:</strong> {selectedOrder.customer.instructions}
                  </p>
                )}
              </div>
            </div>

            {/* 2. Ordered Products Snapshot */}
            <div className="flex flex-col gap-2">
              <h3 className="text-xs font-bold text-stone-700 uppercase tracking-wider">
                Products Snapshot
              </h3>
              <div className="rounded-xl border border-[var(--border)] divide-y divide-[var(--border)] overflow-hidden">
                {selectedOrder.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="p-3 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="relative h-10 w-10 rounded-lg bg-stone-100 overflow-hidden shrink-0 border border-stone-200">
                        <Image
                          src={item.image}
                          alt={item.name}
                          fill
                          unoptimized={item.image.startsWith("http")}
                          className="object-cover"
                          sizes="40px"
                        />
                      </div>
                      <div>
                        <strong className="block text-[var(--foreground)]">
                          {item.name}
                        </strong>
                        {item.sku && (
                          <span className="font-mono text-[10px] text-stone-400 block">
                            SKU: {item.sku}
                          </span>
                        )}
                        <span className="text-[11px] text-stone-500">
                          {item.selectedColor || "Standard"} • Qty: {item.quantity} × ₹
                          {item.unitPrice}
                        </span>
                      </div>
                    </div>
                    <span className="font-bold text-[var(--foreground)]">
                      ₹{(item.unitPrice * item.quantity).toLocaleString("en-IN")}
                    </span>
                  </div>
                ))}
                <div className="p-3 bg-stone-50/70 flex flex-col gap-1 text-xs">
                  <div className="flex items-center justify-between text-stone-600">
                    <span>Estimated Subtotal</span>
                    <span>
                      ₹{selectedOrder.estimatedSubtotal.toLocaleString("en-IN")}
                    </span>
                  </div>
                  <div className="flex items-center justify-between font-bold text-[var(--foreground)]">
                    <span>Grand Total (Shipping: ₹{selectedOrder.shippingFee ?? 0})</span>
                    <span className="text-sm">
                      ₹
                      {(
                        selectedOrder.grandTotal ?? selectedOrder.estimatedSubtotal
                      ).toLocaleString("en-IN")}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* 3. Status Progression Selector (requires orders:write) */}
            <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/40 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-blue-950 uppercase tracking-wider">
                  Update Fabrication Status
                </span>
                <span className="text-[10px] text-blue-800 font-semibold">
                  12-Step Lifecycle
                </span>
              </div>

              {canWriteOrders ? (
                <div className="flex flex-col gap-2">
                  <select
                    value={newStatus}
                    onChange={(e) =>
                      setNewStatus(e.target.value as OrderRequestStatus)
                    }
                    className="w-full px-3 py-2 rounded-xl border border-blue-300 bg-white text-xs font-bold text-stone-800 focus:outline-hidden"
                  >
                    {ALL_12_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>

                  <input
                    type="text"
                    value={statusChangeNote}
                    onChange={(e) => setStatusChangeNote(e.target.value)}
                    placeholder="Optional status update note for history..."
                    className="w-full px-3 py-2 rounded-xl border border-blue-200 bg-white text-xs placeholder:text-stone-400 focus:outline-hidden"
                  />

                  <button
                    type="button"
                    disabled={isMutating}
                    onClick={handleUpdateStatus}
                    className="w-full py-2 rounded-xl bg-[var(--primary)] text-white text-xs font-bold hover:bg-[var(--primary-hover)] disabled:opacity-50 transition-colors shadow-2xs cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Update Order Status</span>
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-xs text-stone-600">
                  <Lock className="h-3.5 w-3.5" />
                  <span>Requires `orders:write` permission to change status.</span>
                </div>
              )}
            </div>

            {/* 4. Payment Status (requires orders:payment) */}
            <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/40 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-emerald-950 uppercase tracking-wider">
                  Payment Status Verification
                </span>
                <span className="text-[10px] text-emerald-800 font-semibold">
                  Separate Ledger
                </span>
              </div>

              {canManagePayments ? (
                <div className="flex flex-col gap-2">
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={newPaymentStatus}
                      onChange={(e) => { setNewPaymentStatus(e.target.value as PaymentStatus); setPaymentIdempotencyKey(""); }}
                      className="w-full px-3 py-2 rounded-xl border border-emerald-300 bg-white text-xs font-bold text-stone-800 focus:outline-hidden"
                    >
                      {ALL_PAYMENT_STATUSES.map((ps) => (
                        <option key={ps} value={ps}>
                          {ps}
                        </option>
                      ))}
                    </select>

                    <input
                      type="text"
                      value={paymentMethod}
                      onChange={(e) => { setPaymentMethod(e.target.value); setPaymentIdempotencyKey(""); }}
                      placeholder="Method (UPI / Bank)"
                      className="w-full px-3 py-2 rounded-xl border border-emerald-200 bg-white text-xs focus:outline-hidden"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={paymentAmount}
                      onChange={(e) => { setPaymentAmount(e.target.value); setPaymentIdempotencyKey(""); }}
                      placeholder="Amount received (INR)"
                      className="w-full px-3 py-2 rounded-xl border border-emerald-200 bg-white text-xs focus:outline-hidden"
                    />
                    <input
                      type="text"
                      value={paymentRef}
                      onChange={(e) => { setPaymentRef(e.target.value); setPaymentIdempotencyKey(""); }}
                      placeholder="Transaction Ref (optional)"
                      className="w-full px-3 py-2 rounded-xl border border-emerald-200 bg-white text-xs font-mono focus:outline-hidden"
                    />
                    <input
                      type="text"
                      value={paymentNote}
                      onChange={(e) => setPaymentNote(e.target.value)}
                      placeholder="Verification note..."
                      className="w-full px-3 py-2 rounded-xl border border-emerald-200 bg-white text-xs focus:outline-hidden"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={isMutating}
                    onClick={handleUpdatePayment}
                    className="w-full py-2 rounded-xl bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 disabled:opacity-50 transition-colors shadow-2xs cursor-pointer"
                  >
                    Update Payment Status
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-xs text-stone-600">
                  <Lock className="h-3.5 w-3.5" />
                  <span>
                    Current: <strong>{selectedOrder.paymentStatus || "Unpaid"}</strong>{" "}
                    (Billing permission required to modify).
                  </span>
                </div>
              )}
            </div>

            {/* 5. Status History & Audit Log */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-stone-700 uppercase tracking-wider">
                <History className="h-3.5 w-3.5 text-stone-400" />
                <span>Status History &amp; Audit Log</span>
              </div>

              <div className="max-h-44 overflow-y-auto rounded-xl border border-[var(--border)] p-3 space-y-2.5 bg-stone-50/50">
                {!selectedOrder.statusHistory ||
                selectedOrder.statusHistory.length === 0 ? (
                  <div className="text-[11px] text-stone-400">
                    Initial submission record.
                  </div>
                ) : (
                  selectedOrder.statusHistory.map((item, idx) => (
                    <div
                      key={idx}
                      className="text-xs flex flex-col gap-0.5 border-l-2 border-blue-400 pl-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <strong className="text-[var(--foreground)]">
                          {item.status}
                        </strong>
                        <span className="text-[10px] text-stone-400">
                          {new Date(item.timestamp).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                      {item.note && (
                        <p className="text-[11px] text-stone-600">{item.note}</p>
                      )}
                      <span className="text-[10px] text-stone-400">
                        By: {item.updatedBy || "Staff"}
                      </span>
                    </div>
                  ))
                )}

                {auditLogs.length > 0 && (
                  <div className="pt-2 border-t border-[var(--border)] space-y-1.5">
                    <span className="text-[10px] font-bold uppercase text-stone-500 block">
                      Admin Audit Trail ({auditLogs.length})
                    </span>
                    {auditLogs.slice(0, 6).map((log) => (
                      <div
                        key={log.id}
                        className="text-[11px] text-stone-600 flex items-center justify-between gap-2"
                      >
                        <span className="font-mono text-[10px] text-stone-700">
                          {log.action} · {log.admin.name}
                        </span>
                        <span className="text-[10px] text-stone-400">
                          {new Date(log.timestamp).toLocaleDateString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* 6. Internal Admin Notes */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-stone-700 uppercase tracking-wider">
                <MessageSquare className="h-3.5 w-3.5 text-stone-400" />
                <span>Internal Workshop Notes</span>
              </div>

              {selectedOrder.internalNotes &&
                selectedOrder.internalNotes.length > 0 && (
                  <div className="space-y-1.5 mb-1">
                    {selectedOrder.internalNotes.map((note) => (
                      <div
                        key={note.id}
                        className="p-2.5 rounded-xl bg-amber-50/60 border border-amber-200 text-xs"
                      >
                        <div className="flex items-center justify-between font-bold text-amber-900 text-[11px]">
                          <span>{note.author}</span>
                          <span className="font-normal text-[10px] text-stone-400">
                            {new Date(note.createdAt).toLocaleDateString()}
                          </span>
                        </div>
                        <p className="text-stone-700 mt-1">{note.content}</p>
                      </div>
                    ))}
                  </div>
                )}

              {canWriteOrders && (
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newInternalNote}
                    onChange={(e) => setNewInternalNote(e.target.value)}
                    placeholder="Add internal technician note..."
                    className="flex-1 px-3 py-2 rounded-xl border border-[var(--border)] bg-white text-xs placeholder:text-stone-400 focus:outline-hidden"
                  />
                  <button
                    type="button"
                    disabled={isMutating || !newInternalNote.trim()}
                    onClick={handleAddNote}
                    className="px-3.5 py-2 rounded-xl bg-stone-800 text-white text-xs font-bold hover:bg-stone-900 disabled:opacity-40 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function AdminOrdersPage() {
  return (
    <Suspense
      fallback={
        <div className="p-12 text-center text-xs text-stone-400">
          Loading order management...
        </div>
      }
    >
      <AdminOrdersContent />
    </Suspense>
  );
}
