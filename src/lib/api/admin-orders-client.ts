import { AdminApiError, type FetchLike } from "./admin-api-error";
import type { OrderRequest, OrderRequestStatus, PaymentStatus } from "@/types/order";
import type { AdminOrderAuditEntry } from "@/lib/admin/order-handlers";
import type {
  AdminOrderListSummary,
  AdminOrderSortOption,
} from "@/lib/repositories/order-repository";

export interface AdminOrdersQueryParams {
  q?: string;
  status?: string;
  paymentStatus?: string;
  sort?: AdminOrderSortOption;
  page?: number;
  pageSize?: number;
}

export interface AdminOrdersListResponse {
  success: true;
  orders: OrderRequest[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: AdminOrderListSummary;
}

export interface AdminOrderDetailResponse {
  success: true;
  order: OrderRequest;
  auditLogs: AdminOrderAuditEntry[];
}

async function requestAdminOrdersJson<T>(
  path: string,
  init: RequestInit = {},
  fetchFn: FetchLike = fetch
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetchFn(path, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
    headers,
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok || !payload || payload.success === false) {
    const message =
      (payload && typeof payload.error === "string" && payload.error) ||
      `Request failed with status ${response.status}.`;
    const code = payload && typeof payload.code === "string" ? payload.code : undefined;
    const fieldErrors =
      payload && payload.errors && typeof payload.errors === "object"
        ? (payload.errors as Record<string, string>)
        : undefined;
    throw new AdminApiError(message, response.status, code, fieldErrors);
  }

  return payload as T;
}

export async function fetchAdminOrders(
  params: AdminOrdersQueryParams = {},
  fetchFn?: FetchLike
): Promise<AdminOrdersListResponse> {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.status && params.status !== "All") qs.set("status", params.status);
  if (params.paymentStatus && params.paymentStatus !== "All") {
    qs.set("paymentStatus", params.paymentStatus);
  }
  if (params.sort) qs.set("sort", params.sort);
  if (params.page !== undefined) qs.set("page", String(params.page));
  if (params.pageSize !== undefined) qs.set("pageSize", String(params.pageSize));

  const query = qs.toString();
  return requestAdminOrdersJson<AdminOrdersListResponse>(
    `/api/admin/orders${query ? `?${query}` : ""}`,
    { method: "GET" },
    fetchFn
  );
}

export async function fetchAdminOrderDetail(
  orderId: string,
  fetchFn?: FetchLike
): Promise<AdminOrderDetailResponse> {
  return requestAdminOrdersJson<AdminOrderDetailResponse>(
    `/api/admin/orders/${encodeURIComponent(orderId)}`,
    { method: "GET" },
    fetchFn
  );
}

export async function updateAdminOrderStatus(
  orderId: string,
  payload: { status: OrderRequestStatus | string; note?: string },
  fetchFn?: FetchLike
): Promise<OrderRequest> {
  const res = await requestAdminOrdersJson<{ success: true; order: OrderRequest }>(
    `/api/admin/orders/${encodeURIComponent(orderId)}/status`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
    fetchFn
  );
  return res.order;
}

export async function updateAdminOrderPayment(
  orderId: string,
  payload: {
    paymentStatus: PaymentStatus | string;
    note?: string;
    method?: string;
    transactionRef?: string;
    amount?: number;
    idempotencyKey?: string;
  },
  fetchFn?: FetchLike
): Promise<OrderRequest> {
  const res = await requestAdminOrdersJson<{ success: true; order: OrderRequest }>(
    `/api/admin/orders/${encodeURIComponent(orderId)}/payment`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
    fetchFn
  );
  return res.order;
}

export async function addAdminOrderNote(
  orderId: string,
  content: string,
  fetchFn?: FetchLike
): Promise<OrderRequest> {
  const res = await requestAdminOrdersJson<{ success: true; order: OrderRequest }>(
    `/api/admin/orders/${encodeURIComponent(orderId)}/notes`,
    {
      method: "POST",
      body: JSON.stringify({ content }),
    },
    fetchFn
  );
  return res.order;
}
