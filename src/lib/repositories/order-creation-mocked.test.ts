/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma nested write payloads are intentionally represented by a lightweight test double. */
import assert from "node:assert/strict";
import { ProductAvailability } from "@prisma/client";
import { PrismaOrderRepository } from "./order-repository";
import { validateOrderRequestPayload } from "@/lib/validations/order-schema";

function mockDb() {
  const state: { customer: Record<string, unknown> | null; orders: Array<Record<string, any>> } = { customer: null, orders: [] };
  const product = {
    id: "prod-1", slug: "canonical-part", sku: "NWL-PRD-1", name: "Canonical Part",
    category: { name: "Parts" }, images: [{ url: "/canonical.webp", displayOrder: 1 }],
    price: 250, priceDisplay: "₹250", colors: ["Black"], material: "PLA",
    availability: ProductAvailability.IN_STOCK, available: true, allowBackorders: false,
    trackInventory: true, stockQuantity: 7, isQuoteBased: false,
  };
  const buildRow = (data: any, customer: Record<string, any>) => ({
    id: `row-${state.orders.length + 1}`, orderId: data.orderId, idempotencyKey: data.idempotencyKey,
    status: data.status, paymentStatus: data.paymentStatus, customerId: customer.id, customer,
    recipientName: data.recipientName, recipientEmail: data.recipientEmail, recipientPhone: data.recipientPhone,
    company: data.company, deliveryAddress: data.deliveryAddress, city: data.city, state: data.state,
    pinCode: data.pinCode, preferredContactMethod: data.preferredContactMethod,
    customerInstructions: data.customerInstructions, totalQuantity: data.totalQuantity,
    estimatedSubtotal: data.estimatedSubtotal, shippingFee: data.shippingFee, grandTotal: data.grandTotal,
    paymentPolicyNote: data.paymentPolicyNote, estimatedReviewHours: data.estimatedReviewHours,
    quotationId: null, createdAt: new Date(), updatedAt: new Date(), internalNotes: [], payments: [], tracking: null,
    items: data.items.create.map((line: any) => ({
      ...line, id: `item-${state.orders.length + 1}`, productId: product.id,
      product: { id: product.id, sku: product.sku, slug: product.slug, availability: product.availability },
    })),
    statusHistory: [{ status: data.statusHistory.create.status, timestamp: new Date(), note: data.statusHistory.create.note, updatedBy: data.statusHistory.create.updatedBy }],
  });
  const lookup = (where: Record<string, string>) => state.orders.find((order) =>
    (where.idempotencyKey && order.idempotencyKey === where.idempotencyKey) ||
    (where.orderId && order.orderId === where.orderId)
  ) ?? null;
  const client = {
    orderRequest: { findUnique: async ({ where }: any) => lookup(where) },
    async $transaction<T>(work: (tx: any) => Promise<T>): Promise<T> {
      const draft = { customer: state.customer ? { ...state.customer } : null, orders: [...state.orders] };
      const tx = {
        product: { findMany: async () => [product] },
        orderRequest: {
          findMany: async () => [],
          findUnique: async ({ where }: any) => draft.orders.find((order) => order.orderId === where.orderId) ?? null,
          create: async ({ data }: any) => {
            const row = buildRow(data, draft.customer!);
            draft.orders.push(row);
            return row;
          },
        },
        customer: { upsert: async ({ create }: any) => (draft.customer = { id: "cust-1", ...create }) },
      };
      const result = await work(tx);
      state.customer = draft.customer;
      state.orders = draft.orders;
      return result;
    },
  };
  return { state, product, client };
}

const payload = (email: string) => validateOrderRequestPayload({
  customer: { fullName: "Test Buyer", email, phone: "9876543210", deliveryAddress: "1 Test Rd", city: "Pune", state: "MH", pinCode: "411001", preferredContactMethod: "email" },
  items: [{ productId: "canonical-part", quantity: 2, unitPrice: 0.01, price: 0.01 }],
  estimatedSubtotal: 0.02, grandTotal: 0.02, status: "Delivered", paymentStatus: "Payment Confirmed",
});

async function run() {
  const db = mockDb();
  const repository = new PrismaOrderRepository(() => db.client as never);
  const validated = payload("buyer@example.test");
  assert.equal(validated.success, true);
  if (!validated.success || !validated.data) throw new Error("Test fixture should validate.");
  const created = await repository.createOrderRequest(validated.data, { idempotencyKey: "public-order-idempotency-1" });
  assert.equal(created.order.status, "Request Submitted");
  assert.equal(created.order.paymentStatus, "Unpaid");
  assert.equal(created.order.grandTotal, 500);
  assert.equal(created.order.items[0].unitPrice, 250);
  db.product.name = "Changed Catalogue Name";
  db.product.price = 999;
  assert.equal(db.state.orders[0].items[0].name, "Canonical Part", "Persisted item snapshot is independent of later catalogue edits.");
  assert.equal(Number(db.state.orders[0].items[0].unitPrice), 250);
  assert.equal(db.product.stockQuantity, 7, "Order request must not decrement stock.");
  const retried = await repository.createOrderRequest(validated.data, { idempotencyKey: "public-order-idempotency-1" });
  assert.equal(retried.isDuplicate, true);
  assert.equal(retried.order.orderId, created.order.orderId);
  assert.equal(db.state.orders.length, 1);

  const rollbackInput = payload("rollback@example.test");
  assert.equal(rollbackInput.success, true);
  if (!rollbackInput.success || !rollbackInput.data) throw new Error("Rollback fixture should validate.");
  await assert.rejects(repository.createOrderRequest(rollbackInput.data, {
    idempotencyKey: "public-order-rollback-key", _simulateFailureAfterInsertForTest: true,
  }));
  assert.equal(db.state.orders.length, 1, "Failed transaction must not persist an order.");
  assert.equal(db.state.customer?.email, "buyer@example.test", "Failed transaction must roll back a customer upsert.");
  console.log("Mocked public order integrity tests passed.");
}

void run();
