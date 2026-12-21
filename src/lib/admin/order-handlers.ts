import { NextRequest, NextResponse } from "next/server";
import {
  requireAdminApiSession,
  type RequireAdminOptions,
} from "@/lib/auth/admin-guard";
import {
  RepositoryError,
  prismaAuditRepository,
  prismaOrderRepository,
  type AdminAuditStore,
  type AdminOrderListOptions,
  type AdminOrderListResult,
  type AdminOrderSortOption,
} from "@/lib/repositories";
import {
  ORDER_ID_PARAM_PATTERN,
  validateAddInternalNotePayload,
  validateUpdateOrderStatusPayload,
  validateUpdatePaymentStatusPayload,
} from "@/lib/validations/admin-order-schema";
import type { OrderRequest, OrderRequestStatus, PaymentStatus } from "@/types/order";

const ALLOWED_SORTS = new Set<AdminOrderSortOption>([
  "newest",
  "oldest",
  "amount-high",
  "amount-low",
]);

export interface AdminOrderAuditEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown> | null;
  timestamp: number;
  admin: { id: string; name: string; role: string };
}

export interface AdminOrderStore {
  listOrders(options?: AdminOrderListOptions): Promise<AdminOrderListResult>;
  getOrderByOrderId(orderId: string): Promise<OrderRequest | null>;
  updateOrderStatus(params: {
    orderId: string;
    status: OrderRequestStatus | string;
    note?: string;
    updatedBy: string;
    actorAdminId: string;
  }): Promise<OrderRequest | null>;
  updatePaymentStatus(params: {
    orderId: string;
    paymentStatus: PaymentStatus | string;
    note?: string;
    method?: string;
    transactionRef?: string;
    amount?: number;
    idempotencyKey?: string;
    updatedBy: string;
    actorAdminId: string;
  }): Promise<OrderRequest | null>;
  addInternalNote(params: {
    orderId: string;
    content: string;
    authorId: string;
  }): Promise<OrderRequest | null>;
}

export interface AdminOrderAuditReader extends AdminAuditStore {
  listEntityAuditLogs?(
    entityType: string,
    entityId: string,
    limit?: number
  ): Promise<AdminOrderAuditEntry[]>;
}

export interface AdminOrderHandlerDeps {
  orderRepo?: AdminOrderStore;
  auditRepo?: AdminOrderAuditReader;
  authOptions?: Pick<RequireAdminOptions, "secretOverride" | "authStoreOverride">;
}

function noStoreJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
    },
  });
}

function parsePositiveInt(
  raw: string | null,
  name: string,
  max: number
): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new RepositoryError(
      `Invalid "${name}" parameter. Expected an integer between 1 and ${max}.`,
      "VALIDATION_ERROR"
    );
  }
  return parsed;
}

async function parseJsonBody(
  req: NextRequest
): Promise<{ ok: true; data: unknown } | { ok: false; response: NextResponse }> {
  try {
    const data = await req.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        {
          success: false,
          error: "Invalid JSON request body.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      ),
    };
  }
}

function mapFailure(error: unknown, fallbackMessage: string): NextResponse {
  if (error instanceof RepositoryError) {
    const status =
      error.code === "VALIDATION_ERROR"
        ? 400
        : error.code === "NOT_FOUND"
        ? 404
        : error.code === "CONFLICT" || error.code === "CONSTRAINT_VIOLATION"
        ? 409
        : error.code === "DATABASE_UNAVAILABLE"
        ? 503
        : 500;
    return NextResponse.json(
      { success: false, error: error.message, code: error.code },
      { status }
    );
  }

  console.error("[Admin Orders API] Unexpected error");
  return NextResponse.json(
    { success: false, error: fallbackMessage, code: "INTERNAL_ERROR" },
    { status: 500 }
  );
}

export async function handleAdminListOrders(
  req: NextRequest,
  deps: AdminOrderHandlerDeps = {}
): Promise<NextResponse> {
  const auth = await requireAdminApiSession(req, {
    permissions: ["orders:read"],
    skipCsrf: true,
    ...deps.authOptions,
  });
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const page = parsePositiveInt(searchParams.get("page"), "page", 1000) ?? 1;
    const rawSize = searchParams.get("pageSize") ?? searchParams.get("limit");
    const pageSize = parsePositiveInt(rawSize, "pageSize", 100) ?? 25;

    const q = searchParams.get("q")?.trim();
    if (q && q.length > 120) {
      throw new RepositoryError(
        'Search query "q" cannot exceed 120 characters.',
        "VALIDATION_ERROR"
      );
    }

    const status = searchParams.get("status")?.trim() || undefined;
    const paymentStatus = searchParams.get("paymentStatus")?.trim() || undefined;
    const sortRaw = searchParams.get("sort")?.trim() || "newest";
    if (!ALLOWED_SORTS.has(sortRaw as AdminOrderSortOption)) {
      throw new RepositoryError('Invalid "sort" parameter.', "VALIDATION_ERROR");
    }

    const orderRepo = deps.orderRepo ?? prismaOrderRepository;
    const result = await orderRepo.listOrders({
      q: q || undefined,
      status: status && status !== "All" ? status : undefined,
      paymentStatus:
        paymentStatus && paymentStatus !== "All" ? paymentStatus : undefined,
      sort: sortRaw as AdminOrderSortOption,
      page,
      pageSize,
    });

    return noStoreJson({ success: true, ...result }, 200);
  } catch (error) {
    return mapFailure(error, "Unable to list admin orders.");
  }
}

export async function handleAdminGetOrder(
  req: NextRequest,
  orderId: string,
  deps: AdminOrderHandlerDeps = {}
): Promise<NextResponse> {
  const auth = await requireAdminApiSession(req, {
    permissions: ["orders:read"],
    skipCsrf: true,
    ...deps.authOptions,
  });
  if (!auth.ok) return auth.response;

  const trimmed = orderId?.trim().toUpperCase() || "";
  if (!ORDER_ID_PARAM_PATTERN.test(trimmed)) {
    return NextResponse.json(
      {
        success: false,
        error: "Invalid order reference identifier.",
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  try {
    const orderRepo = deps.orderRepo ?? prismaOrderRepository;
    const auditRepo = deps.auditRepo ?? prismaAuditRepository;

    const order = await orderRepo.getOrderByOrderId(trimmed);
    if (!order) {
      return NextResponse.json(
        { success: false, error: "Order request not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const auditLogs = auditRepo.listEntityAuditLogs
      ? await auditRepo.listEntityAuditLogs("OrderRequest", order.orderId, 30)
      : [];

    return noStoreJson({ success: true, order, auditLogs }, 200);
  } catch (error) {
    return mapFailure(error, "Unable to retrieve order request details.");
  }
}

export async function handleAdminUpdateOrderStatus(
  req: NextRequest,
  orderId: string,
  deps: AdminOrderHandlerDeps = {}
): Promise<NextResponse> {
  const auth = await requireAdminApiSession(req, {
    permissions: ["orders:write"],
    ...deps.authOptions,
  });
  if (!auth.ok) return auth.response;

  const trimmed = orderId?.trim().toUpperCase() || "";
  if (!ORDER_ID_PARAM_PATTERN.test(trimmed)) {
    return NextResponse.json(
      {
        success: false,
        error: "Invalid order reference identifier.",
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  const parsed = await parseJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const validation = validateUpdateOrderStatusPayload(parsed.data);
  if (!validation.success || !validation.data) {
    return NextResponse.json(
      {
        success: false,
        error: validation.firstError || "Invalid status update payload.",
        errors: validation.errors,
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  const orderRepo = deps.orderRepo ?? prismaOrderRepository;
  try {
    const existing = await orderRepo.getOrderByOrderId(trimmed);
    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Order request not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const updated = await orderRepo.updateOrderStatus({
      orderId: trimmed,
      status: validation.data.status,
      note: validation.data.note,
      updatedBy: auth.session.user.name,
      actorAdminId: auth.session.user.id,
    });

    if (!updated) {
      return NextResponse.json(
        { success: false, error: "Order request not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, order: updated }, { status: 200 });
  } catch (error) {
    return mapFailure(error, "Unable to update order status.");
  }
}

export async function handleAdminUpdateOrderPayment(
  req: NextRequest,
  orderId: string,
  deps: AdminOrderHandlerDeps = {}
): Promise<NextResponse> {
  const auth = await requireAdminApiSession(req, {
    permissions: ["orders:payment"],
    ...deps.authOptions,
  });
  if (!auth.ok) return auth.response;

  const trimmed = orderId?.trim().toUpperCase() || "";
  if (!ORDER_ID_PARAM_PATTERN.test(trimmed)) {
    return NextResponse.json(
      {
        success: false,
        error: "Invalid order reference identifier.",
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  const parsed = await parseJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const validation = validateUpdatePaymentStatusPayload(parsed.data);
  if (!validation.success || !validation.data) {
    return NextResponse.json(
      {
        success: false,
        error: validation.firstError || "Invalid payment update payload.",
        errors: validation.errors,
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  const orderRepo = deps.orderRepo ?? prismaOrderRepository;
  try {
    const existing = await orderRepo.getOrderByOrderId(trimmed);
    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Order request not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const updated = await orderRepo.updatePaymentStatus({
      orderId: trimmed,
      paymentStatus: validation.data.paymentStatus,
      note: validation.data.note,
      method: validation.data.method,
      transactionRef: validation.data.transactionRef,
      amount: validation.data.amount,
      updatedBy: auth.session.user.name,
      actorAdminId: auth.session.user.id,
      idempotencyKey: validation.data.idempotencyKey,
    });

    if (!updated) {
      return NextResponse.json(
        { success: false, error: "Order request not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, order: updated }, { status: 200 });
  } catch (error) {
    return mapFailure(error, "Unable to update payment status.");
  }
}

export async function handleAdminAddOrderNote(
  req: NextRequest,
  orderId: string,
  deps: AdminOrderHandlerDeps = {}
): Promise<NextResponse> {
  const auth = await requireAdminApiSession(req, {
    permissions: ["orders:write"],
    ...deps.authOptions,
  });
  if (!auth.ok) return auth.response;

  const trimmed = orderId?.trim().toUpperCase() || "";
  if (!ORDER_ID_PARAM_PATTERN.test(trimmed)) {
    return NextResponse.json(
      {
        success: false,
        error: "Invalid order reference identifier.",
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  const parsed = await parseJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const validation = validateAddInternalNotePayload(parsed.data);
  if (!validation.success || !validation.data) {
    return NextResponse.json(
      {
        success: false,
        error: validation.firstError || "Invalid internal note payload.",
        errors: validation.errors,
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  const orderRepo = deps.orderRepo ?? prismaOrderRepository;
  const auditRepo = deps.auditRepo ?? prismaAuditRepository;

  try {
    const updated = await orderRepo.addInternalNote({
      orderId: trimmed,
      content: validation.data.content,
      authorId: auth.session.user.id,
    });

    if (!updated) {
      return NextResponse.json(
        { success: false, error: "Order request not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    await auditRepo.recordAction({
      adminId: auth.session.user.id,
      action: "ORDER_NOTE_ADDED",
      entityType: "OrderRequest",
      entityId: updated.orderId,
      metadata: {
        authorName: auth.session.user.name,
        contentLength: validation.data.content.length,
      },
    });

    return NextResponse.json({ success: true, order: updated }, { status: 201 });
  } catch (error) {
    return mapFailure(error, "Unable to add internal note.");
  }
}
