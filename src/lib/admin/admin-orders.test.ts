import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { getPrismaClient } from "@/lib/db/prisma";
import { hashPassword } from "@/lib/auth/password";
import {
  ADMIN_SESSION_COOKIE_NAME,
  signSessionToken,
} from "@/lib/auth/session";
import type { AdminRole } from "@/lib/auth/permissions";
import type {
  AdminAuthStore,
  PersistentSessionLookupResult,
  SafeAdminAccount,
} from "@/lib/repositories/admin-auth-repository";
import {
  RepositoryError,
  prismaOrderRepository,
  type AdminOrderListResult,
} from "@/lib/repositories";
import { validateOrderRequestPayload } from "@/lib/validations/order-schema";
import {
  handleAdminAddOrderNote,
  handleAdminGetOrder,
  handleAdminListOrders,
  handleAdminUpdateOrderPayment,
  handleAdminUpdateOrderStatus,
  type AdminOrderAuditReader,
  type AdminOrderHandlerDeps,
  type AdminOrderStore,
} from "@/lib/admin/order-handlers";
import {
  addAdminOrderNote,
  fetchAdminOrderDetail,
  fetchAdminOrders,
  updateAdminOrderPayment,
  updateAdminOrderStatus,
} from "@/lib/api/admin-orders-client";
import type { OrderRequest } from "@/types/order";

const TEST_SECRET = "test_only_auth_secret_for_step_4_9_orders_suite_123456";

function makeReq(
  urlPath: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    origin?: string | null;
  } = {}
): NextRequest {
  const method = options.method || "GET";
  const headers = new Headers();
  headers.set("host", "localhost:3000");
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (options.cookie) {
    headers.set("cookie", `${ADMIN_SESSION_COOKIE_NAME}=${options.cookie}`);
  }
  if (options.origin !== undefined && options.origin !== null) {
    headers.set("origin", options.origin);
  }

  return new NextRequest(`http://localhost:3000${urlPath}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

function createInMemoryAuthStore(roles: AdminRole[]) {
  const users = new Map<string, SafeAdminAccount>();
  const sessions = new Map<string, PersistentSessionLookupResult>();

  for (const role of roles) {
    const id = `mem-order-admin-${role.toLowerCase()}`;
    users.set(id, {
      id,
      email: `${role.toLowerCase()}@orders.test.local`,
      name: `Order ${role}`,
      role,
      isActive: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }

  const store: AdminAuthStore = {
    async findByEmailWithHash() {
      return null;
    },
    async findById(id: string) {
      return users.get(id) ?? null;
    },
    async recordFailedLoginAttempt() {
      return { failedLoginAttempts: 0, lockedUntil: null };
    },
    async recordSuccessfulLogin() {},
    async createSession(input) {
      const user = users.get(input.adminId)!;
      const record = {
        id: `sess-${input.adminId}`,
        adminId: input.adminId,
        expiresAt: input.expiresAt,
        revokedAt: null,
        createdAt: new Date(),
        lastSeenAt: new Date(),
      };
      sessions.set(input.tokenHash, {
        session: record,
        user,
        passwordUpdatedAt: new Date("2026-11-28T00:00:00Z"),
      });
      return record;
    },
    async findSessionByTokenHash(tokenHash: string) {
      return sessions.get(tokenHash) ?? null;
    },
    async revokeSessionByTokenHash() {
      return { revoked: false };
    },
    async revokeAllSessionsForAdmin() {
      return 0;
    },
    async touchSessionLastSeen() {},
    async recordAuditEvent() {},
  };

  async function issueToken(role: AdminRole): Promise<string> {
    const userId = `mem-order-admin-${role.toLowerCase()}`;
    const { token, tokenHash } = await signSessionToken(userId, {
      secretOverride: TEST_SECRET,
    });
    await store.createSession({
      adminId: userId,
      tokenHash,
      expiresAt: new Date(Date.now() + 3600_000),
    });
    return token;
  }

  return { store, issueToken, users };
}

function createInMemoryOrderHarness(users: Map<string, SafeAdminAccount>) {
  const orders = new Map<string, OrderRequest>([
    [
      "NWL-ORD-20261128-1001",
      {
        orderId: "NWL-ORD-20261128-1001",
        status: "Request Submitted",
        paymentStatus: "Unpaid",
        customer: {
          fullName: "Asha Kulkarni",
          email: "fixture-1@example.test",
          phone: "9876543210",
          deliveryAddress: "14 MG Road",
          city: "Pune",
          state: "Maharashtra",
          pinCode: "411001",
          preferredContactMethod: "whatsapp",
        },
        items: [
          {
            productId: "ribbed-planter",
            sku: "NWL-PRD-1001",
            slug: "ribbed-planter",
            name: "Ribbed Geometric Planter",
            category: "Planters",
            image: "/images/product-ribbed-planter.webp",
            unitPrice: 599,
            priceDisplay: "₹599",
            quantity: 2,
            availability: "in_stock",
            maxAllowedQuantity: 10,
          },
        ],
        totalQuantity: 2,
        estimatedSubtotal: 1198,
        shippingFee: 0,
        grandTotal: 1198,
        paymentPolicyNote: "No online payment collected.",
        createdAt: 1000,
        updatedAt: 1000,
        estimatedReviewHours: 24,
        statusHistory: [
          {
            status: "Request Submitted",
            timestamp: 1000,
            updatedBy: "Customer (Web)",
          },
        ],
        internalNotes: [],
        payments: [],
      },
    ],
  ]);

  let failAudit = false;
  const audits: Array<{ action: string; entityId: string; adminId: string }> = [];

  const orderRepo: AdminOrderStore = {
    async listOrders(): Promise<AdminOrderListResult> {
      const list = Array.from(orders.values());
      const confirmedRevenue = list
        .filter((o) => o.paymentStatus === "Payment Confirmed")
        .reduce((sum, o) => sum + (o.grandTotal ?? o.estimatedSubtotal), 0);
      return {
        orders: list,
        total: list.length,
        page: 1,
        pageSize: 25,
        totalPages: 1,
        summary: {
          totalCount: list.length,
          pendingReviewCount: list.filter((o) => o.status === "Request Submitted")
            .length,
          inProductionCount: 0,
          confirmedRevenue,
        },
      };
    },
    async getOrderByOrderId(orderId) {
      return orders.get(orderId) ?? null;
    },
    async updateOrderStatus(params) {
      const existing = orders.get(params.orderId);
      if (!existing) return null;
      if (failAudit) throw new RepositoryError("Simulated audit write failure", "QUERY_FAILED");
      audits.push({ action: "ORDER_STATUS_CHANGED", entityId: params.orderId, adminId: params.actorAdminId });
      const next: OrderRequest = {
        ...existing,
        status: params.status as OrderRequest["status"],
        updatedAt: Date.now(),
        statusHistory: [
          ...(existing.statusHistory ?? []),
          {
            status: params.status as OrderRequest["status"],
            timestamp: Date.now(),
            note: params.note,
            updatedBy: params.updatedBy,
          },
        ],
      };
      orders.set(params.orderId, next);
      return next;
    },
    async updatePaymentStatus(params) {
      const existing = orders.get(params.orderId);
      if (!existing) return null;
      const prior = existing.payments?.find((payment) => payment.id === params.idempotencyKey);
      if (prior) return existing;
      if (failAudit) throw new RepositoryError("Simulated audit write failure", "QUERY_FAILED");
      audits.push({ action: "ORDER_PAYMENT_UPDATED", entityId: params.orderId, adminId: params.actorAdminId });
      const next: OrderRequest = {
        ...existing,
        paymentStatus: params.paymentStatus as OrderRequest["paymentStatus"],
        updatedAt: Date.now(),
        payments: [
          {
            id: params.idempotencyKey || `pay-${Date.now()}`,
            amount: params.amount ?? 0,
            method: params.method || "UPI",
            transactionRef: params.transactionRef,
            status: params.paymentStatus as NonNullable<OrderRequest["paymentStatus"]>,
            paidAt: Date.now(),
            createdAt: Date.now(),
          },
          ...(existing.payments ?? []),
        ],
      };
      orders.set(params.orderId, next);
      return next;
    },
    async addInternalNote(params) {
      const existing = orders.get(params.orderId);
      if (!existing) return null;
      const authorName = users.get(params.authorId)?.name ?? "Admin";
      const next: OrderRequest = {
        ...existing,
        internalNotes: [
          ...(existing.internalNotes ?? []),
          {
            id: `note-${Date.now()}`,
            author: authorName,
            content: params.content,
            createdAt: Date.now(),
          },
        ],
      };
      orders.set(params.orderId, next);
      return next;
    },
  };

  const auditRepo: AdminOrderAuditReader = {
    async recordAction(input) {
      if (failAudit) {
        throw new RepositoryError("Simulated audit write failure", "QUERY_FAILED");
      }
      audits.push({
        action: input.action,
        entityId: input.entityId,
        adminId: input.adminId,
      });
      return { id: `audit-${audits.length}` };
    },
    async listEntityAuditLogs() {
      return [];
    },
  };

  return {
    orderRepo,
    auditRepo,
    audits,
    setOrder: (order: OrderRequest) => orders.set(order.orderId, order),
    setFailAudit: (v: boolean) => {
      failAudit = v;
    },
  };
}

async function runUnitAndSecurityTests() {
  const { store: authStore, issueToken, users } = createInMemoryAuthStore([
    "SUPER_ADMIN",
    "WORKSHOP_LEAD",
    "SLICING_TECH",
    "SUPPORT",
    "BILLING",
  ]);
  const harness = createInMemoryOrderHarness(users);
  const deps: AdminOrderHandlerDeps = {
    orderRepo: harness.orderRepo,
    auditRepo: harness.auditRepo,
    authOptions: {
      secretOverride: TEST_SECRET,
      authStoreOverride: authStore,
    },
  };

  const superToken = await issueToken("SUPER_ADMIN");
  const workshopToken = await issueToken("WORKSHOP_LEAD");
  const slicingToken = await issueToken("SLICING_TECH");
  const supportToken = await issueToken("SUPPORT");
  const billingToken = await issueToken("BILLING");
  const sampleId = "NWL-ORD-20261128-1001";

  // 1. 401 Unauthenticated
  for (const res of [
    await handleAdminListOrders(makeReq("/api/admin/orders"), deps),
    await handleAdminGetOrder(makeReq(`/api/admin/orders/${sampleId}`), sampleId, deps),
    await handleAdminUpdateOrderStatus(
      makeReq(`/api/admin/orders/${sampleId}/status`, { method: "PATCH", body: { status: "Under Review" } }),
      sampleId,
      deps
    ),
    await handleAdminUpdateOrderPayment(
      makeReq(`/api/admin/orders/${sampleId}/payment`, { method: "PATCH", body: { paymentStatus: "Payment Confirmed" } }),
      sampleId,
      deps
    ),
    await handleAdminAddOrderNote(
      makeReq(`/api/admin/orders/${sampleId}/notes`, { method: "POST", body: { content: "Note" } }),
      sampleId,
      deps
    ),
  ]) {
    assert.equal(res.status, 401);
  }

  // 2. 403 RBAC permission matrix
  assert.equal(
    (await handleAdminListOrders(makeReq("/api/admin/orders", { cookie: supportToken }), deps)).status,
    200
  );
  assert.equal(
    (
      await handleAdminUpdateOrderStatus(
        makeReq(`/api/admin/orders/${sampleId}/status`, {
          method: "PATCH",
          cookie: supportToken,
          origin: "http://localhost:3000",
          body: { status: "Under Review" },
        }),
        sampleId,
        deps
      )
    ).status,
    403
  );
  assert.equal(
    (
      await handleAdminUpdateOrderStatus(
        makeReq(`/api/admin/orders/${sampleId}/status`, {
          method: "PATCH",
          cookie: billingToken,
          origin: "http://localhost:3000",
          body: { status: "Under Review" },
        }),
        sampleId,
        deps
      )
    ).status,
    403
  );
  // WORKSHOP_LEAD & SLICING_TECH cannot mutate payments (orders:payment is SUPER_ADMIN / BILLING only)
  assert.equal(
    (
      await handleAdminUpdateOrderPayment(
        makeReq(`/api/admin/orders/${sampleId}/payment`, {
          method: "PATCH",
          cookie: workshopToken,
          origin: "http://localhost:3000",
          body: { paymentStatus: "Payment Confirmed" },
        }),
        sampleId,
        deps
      )
    ).status,
    403
  );
  assert.equal(
    (
      await handleAdminUpdateOrderPayment(
        makeReq(`/api/admin/orders/${sampleId}/payment`, {
          method: "PATCH",
          cookie: slicingToken,
          origin: "http://localhost:3000",
          body: { paymentStatus: "Payment Confirmed" },
        }),
        sampleId,
        deps
      )
    ).status,
    403
  );

  // 3. Cache-Control: no-store on Admin GETs
  const listRes = await handleAdminListOrders(
    makeReq("/api/admin/orders", { cookie: workshopToken }),
    deps
  );
  assert.equal(listRes.status, 200);
  assert.ok((listRes.headers.get("cache-control") ?? "").includes("no-store"));

  const detailRes = await handleAdminGetOrder(
    makeReq(`/api/admin/orders/${sampleId}`, { cookie: workshopToken }),
    sampleId,
    deps
  );
  assert.equal(detailRes.status, 200);
  assert.ok((detailRes.headers.get("cache-control") ?? "").includes("no-store"));

  // 4. CSRF rejection on cross-origin mutations
  const csrfRes = await handleAdminUpdateOrderStatus(
    makeReq(`/api/admin/orders/${sampleId}/status`, {
      method: "PATCH",
      cookie: superToken,
      origin: "https://evil.example",
      body: { status: "Under Review" },
    }),
    sampleId,
    deps
  );
  assert.equal(csrfRes.status, 403);
  assert.equal((await csrfRes.json()).code, "CSRF_FAILED");

  // 5. Validation -> 400
  assert.equal(
    (
      await handleAdminUpdateOrderStatus(
        makeReq(`/api/admin/orders/${sampleId}/status`, {
          method: "PATCH",
          cookie: superToken,
          origin: "http://localhost:3000",
          body: { status: "Bogus Status" },
        }),
        sampleId,
        deps
      )
    ).status,
    400
  );
  assert.equal(
    (
      await handleAdminUpdateOrderPayment(
        makeReq(`/api/admin/orders/${sampleId}/payment`, {
          method: "PATCH",
          cookie: billingToken,
          origin: "http://localhost:3000",
          body: { paymentStatus: "Free" },
        }),
        sampleId,
        deps
      )
    ).status,
    400
  );
  assert.equal(
    (
      await handleAdminAddOrderNote(
        makeReq(`/api/admin/orders/${sampleId}/notes`, {
          method: "POST",
          cookie: workshopToken,
          origin: "http://localhost:3000",
          body: { content: " " },
        }),
        sampleId,
        deps
      )
    ).status,
    400
  );

  // 6. 404 on missing order
  assert.equal(
    (
      await handleAdminGetOrder(
        makeReq("/api/admin/orders/NWL-ORD-20261128-9999", { cookie: superToken }),
        "NWL-ORD-20261128-9999",
        deps
      )
    ).status,
    404
  );

  // 7. Non-silent 500 if AuditLog fails
  harness.setFailAudit(true);
  const auditFailRes = await handleAdminUpdateOrderStatus(
    makeReq(`/api/admin/orders/${sampleId}/status`, {
      method: "PATCH",
      cookie: superToken,
      origin: "http://localhost:3000",
      body: { status: "Under Review" },
    }),
    sampleId,
    deps
  );
  assert.equal(auditFailRes.status, 500);
  harness.setFailAudit(false);

  // 8. Unpaid shipped order MUST NOT count as confirmed revenue
  await handleAdminUpdateOrderStatus(
    makeReq(`/api/admin/orders/${sampleId}/status`, {
      method: "PATCH",
      cookie: workshopToken,
      origin: "http://localhost:3000",
      body: { status: "Shipped" },
    }),
    sampleId,
    deps
  );

  const routeDispatchFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input.toString();
    const method = (init?.method || "GET").toUpperCase();
    const rawBody = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const req = makeReq(urlStr, {
      method,
      body: rawBody,
      cookie: superToken,
      origin: method === "GET" ? undefined : "http://localhost:3000",
    });

    if (urlStr.endsWith("/status")) {
      return handleAdminUpdateOrderStatus(req, urlStr.split("/")[4], deps);
    }
    if (urlStr.endsWith("/payment")) {
      return handleAdminUpdateOrderPayment(req, urlStr.split("/")[4], deps);
    }
    if (urlStr.endsWith("/notes")) {
      return handleAdminAddOrderNote(req, urlStr.split("/")[4], deps);
    }
    if (urlStr.startsWith("/api/admin/orders/")) {
      return handleAdminGetOrder(req, urlStr.split("/")[4], deps);
    }
    if (urlStr.startsWith("/api/admin/orders")) {
      return handleAdminListOrders(req, deps);
    }
    throw new Error(`Unhandled path: ${urlStr}`);
  };

  const unpaidList = await fetchAdminOrders({}, routeDispatchFetch);
  assert.equal(
    unpaidList.summary.confirmedRevenue,
    0,
    "Unpaid Shipped order must never be counted as revenue"
  );

  await updateAdminOrderStatus(
    sampleId,
    { status: "Delivered", note: "Delivered to customer" },
    routeDispatchFetch
  );
  const confirmedOrder = await updateAdminOrderPayment(
    sampleId,
    {
      paymentStatus: "Payment Confirmed",
      method: "UPI",
      transactionRef: "UPI-REF-49",
      amount: 1198,
      idempotencyKey: "admin-payment-retry-key-49",
    },
    routeDispatchFetch
  );
  assert.equal(confirmedOrder.payments?.length, 1, "First manual payment writes one ledger row.");
  const retriedPayment = await updateAdminOrderPayment(
    sampleId,
    {
      paymentStatus: "Payment Confirmed",
      method: "UPI",
      transactionRef: "UPI-REF-49",
      amount: 1198,
      idempotencyKey: "admin-payment-retry-key-49",
    },
    routeDispatchFetch
  );
  assert.equal(retriedPayment.payments?.length, 1, "Retry with the same key does not duplicate a ledger row.");
  assert.ok(harness.audits.some((entry) => entry.action === "ORDER_PAYMENT_UPDATED" && entry.adminId === "mem-order-admin-super_admin"));
  harness.setOrder({ ...confirmedOrder, orderId: "NWL-ORD-20261205-REFUNDED", paymentStatus: "Refunded", grandTotal: 500 });
  harness.setOrder({ ...confirmedOrder, orderId: "NWL-ORD-20261205-PARTIAL", paymentStatus: "Partially Paid", grandTotal: 300 });
  const afterPaymentList = await fetchAdminOrders({}, routeDispatchFetch);
  assert.equal(afterPaymentList.summary.confirmedRevenue, 1198, "Refunded and partially paid orders are excluded from confirmed revenue.");

  const notedOrder = await addAdminOrderNote(
    sampleId,
    "Packed with foam insert.",
    routeDispatchFetch
  );
  assert.equal(notedOrder.internalNotes?.length, 1);

  const detail = await fetchAdminOrderDetail(sampleId, routeDispatchFetch);
  assert.equal(detail.order.orderId, sampleId);

  // 9. Verify the order UI uses server-backed permissions
  const ordersPageSrc = fs.readFileSync(
    path.join(process.cwd(), "src/app/admin/(dashboard)/orders/page.tsx"),
    "utf8"
  );
  assert.ok(!ordersPageSrc.includes("orderService"));
  assert.ok(!ordersPageSrc.includes("Workshop Tech"));
  assert.ok(ordersPageSrc.includes('hasPermission("orders:write")'));
  assert.ok(ordersPageSrc.includes('hasPermission("orders:payment")'));

  console.log("[PASS] Step 4.9 unit, RBAC, CSRF, validation, revenue & UI client tests.");
}

async function runLiveNeonOrderAdminTests() {
  const prisma = getPrismaClient();
  if (!prisma || !process.env.DATABASE_URL) {
    console.log("[SKIP] DATABASE_URL not set; skipping live Neon order admin tests.");
    return;
  }

  const runId = Date.now().toString(36);
  const tempEmail = `step49-customer-${runId}@test.local`;
  const tempAdminId = `step49-admin-${runId}`;
  const tempBillingId = `step49-billing-${runId}`;
  let createdOrderId: string | null = null;

  try {
    // 1. Create isolated customer order via prismaOrderRepository
    const stockBefore = await prisma.product.findUnique({
      where: { id: "ribbed-planter" },
      select: { stockQuantity: true, sku: true },
    });
    assert.ok(stockBefore);

    const validation = validateOrderRequestPayload({
      customer: {
        fullName: "Step49 Snapshot Buyer",
        email: tempEmail,
        phone: "9876500049",
        company: "Snapshot Studio",
        deliveryAddress: "101 Original Snapshot Street",
        city: "Pune",
        state: "Maharashtra",
        pinCode: "411045",
        preferredContactMethod: "email",
        instructions: "Call before dispatch",
      },
      items: [{ productId: "ribbed-planter", quantity: 1, selectedColor: "Cobalt Blue" }],
    });
    assert.equal(validation.success, true);

    const idemKey = `step49-idem-${runId}`;
    const createdRes = await prismaOrderRepository.createOrderRequest(validation.data!, {
      idempotencyKey: idemKey,
    });
    createdOrderId = createdRes.order.orderId;
    assert.equal(createdRes.order.status, "Request Submitted");
    assert.equal(createdRes.order.paymentStatus, "Unpaid");
    assert.equal(createdRes.order.items[0].sku, stockBefore.sku);

    // Stock must remain unchanged
    const stockAfter = await prisma.product.findUnique({
      where: { id: "ribbed-planter" },
      select: { stockQuantity: true },
    });
    assert.equal(stockAfter?.stockQuantity, stockBefore.stockQuantity);

    // Mutate Customer profile directly and confirm historical OrderRequest snapshot is preserved!
    await prisma.customer.update({
      where: { email: tempEmail },
      data: { deliveryAddress: "999 Mutated Profile Road", city: "Mumbai" },
    });
    const fetchedSnapshot = await prismaOrderRepository.getOrderByOrderId(createdOrderId);
    assert.equal(
      fetchedSnapshot?.customer.deliveryAddress,
      "101 Original Snapshot Street"
    );
    assert.equal(fetchedSnapshot?.customer.city, "Pune");
    assert.equal(fetchedSnapshot?.customer.preferredContactMethod, "email");
    assert.equal(fetchedSnapshot?.customer.instructions, "Call before dispatch");

    // Verify masked tracking view still masks PII
    const trackingRecord = await prismaOrderRepository.getOrderForPublicTracking(createdOrderId);
    assert.ok(trackingRecord);
    assert.equal(trackingRecord.customerEmail, tempEmail.toLowerCase());
    assert.equal("customer" in trackingRecord, false);
    assert.equal("items" in trackingRecord, false);

    // 2. Create temporary WORKSHOP_LEAD and BILLING admins
    const passwordHash = await hashPassword("TempOrderAdmin#49!");
    await prisma.adminUser.createMany({
      data: [
        {
          id: tempAdminId,
          email: `step49-lead-${runId}@test.local`,
          name: "Step49 Workshop Lead",
          role: "WORKSHOP_LEAD",
          isActive: true,
          passwordHash,
        },
        {
          id: tempBillingId,
          email: `step49-billing-${runId}@test.local`,
          name: "Step49 Billing Lead",
          role: "BILLING",
          isActive: true,
          passwordHash,
        },
      ],
    });

    const rawSecret =
      process.env.AUTH_SECRET || "dev_only_fallback_secret_for_local_testing";
    const leadTok = await signSessionToken(tempAdminId, { secretOverride: rawSecret });
    const billTok = await signSessionToken(tempBillingId, { secretOverride: rawSecret });
    await prisma.adminSession.createMany({
      data: [
        {
          adminId: tempAdminId,
          tokenHash: leadTok.tokenHash,
          expiresAt: new Date(Date.now() + 3600_000),
        },
        {
          adminId: tempBillingId,
          tokenHash: billTok.tokenHash,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
    });

    const liveDeps: AdminOrderHandlerDeps = {
      authOptions: { secretOverride: rawSecret },
    };

    // Lead updates status + adds internal note; Billing confirms payment
    const statusRes = await handleAdminUpdateOrderStatus(
      makeReq(`/api/admin/orders/${createdOrderId}/status`, {
        method: "PATCH",
        cookie: leadTok.token,
        origin: "http://localhost:3000",
        body: { status: "Under Review", note: "Filament batch verified" },
      }),
      createdOrderId,
      liveDeps
    );
    assert.equal(statusRes.status, 200);
    assert.equal((await statusRes.json()).order.status, "Under Review");

    const noteRes = await handleAdminAddOrderNote(
      makeReq(`/api/admin/orders/${createdOrderId}/notes`, {
        method: "POST",
        cookie: leadTok.token,
        origin: "http://localhost:3000",
        body: { content: "Requires 0.16mm layer height." },
      }),
      createdOrderId,
      liveDeps
    );
    assert.equal(noteRes.status, 201);

    const payRes = await handleAdminUpdateOrderPayment(
      makeReq(`/api/admin/orders/${createdOrderId}/payment`, {
        method: "PATCH",
        cookie: billTok.token,
        origin: "http://localhost:3000",
        body: {
          paymentStatus: "Payment Confirmed",
          method: "UPI",
          transactionRef: `UPI-${runId}`,
          amount: createdRes.order.grandTotal,
          idempotencyKey: `admin-payment-${runId}`,
          note: "Verified in bank feed",
        },
      }),
      createdOrderId,
      liveDeps
    );
    assert.equal(payRes.status, 200);
    const payBody = await payRes.json();
    assert.equal(payBody.order.paymentStatus, "Payment Confirmed");
    assert.equal(payBody.order.payments.length, 1);

    // Detail endpoint includes statusHistory, internalNotes, payments, and AuditLogs
    const detailRes = await handleAdminGetOrder(
      makeReq(`/api/admin/orders/${createdOrderId}`, { cookie: leadTok.token }),
      createdOrderId,
      liveDeps
    );
    assert.equal(detailRes.status, 200);
    const detailBody = await detailRes.json();
    assert.equal(detailBody.order.internalNotes.length, 1);
    assert.equal(detailBody.order.internalNotes[0].author, "Step49 Workshop Lead");
    assert.ok(detailBody.auditLogs.length >= 3);

    console.log("[PASS] Step 4.9 live Neon order admin & snapshot tests passed.");
  } finally {
    await prisma.auditLog.deleteMany({
      where: { adminId: { in: [tempAdminId, tempBillingId] } },
    });
    if (createdOrderId) {
      await prisma.payment.deleteMany({
        where: { orderRequest: { orderId: createdOrderId } },
      });
      await prisma.orderRequest.deleteMany({
        where: { orderId: createdOrderId },
      });
    }
    await prisma.customer.deleteMany({ where: { email: tempEmail } });
    await prisma.adminSession.deleteMany({
      where: { adminId: { in: [tempAdminId, tempBillingId] } },
    });
    await prisma.adminUser.deleteMany({
      where: { id: { in: [tempAdminId, tempBillingId] } },
    });
  }
}

async function main() {
  await runUnitAndSecurityTests();
  await runLiveNeonOrderAdminTests();
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[FAIL] Step 4.9 test suite failed:", err);
    process.exit(1);
  });
