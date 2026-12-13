/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma interactive transaction mock uses dynamic select/create input objects. */
import assert from "node:assert/strict";
import { OrderRequestStatus, PaymentStatus } from "@prisma/client";
import { PrismaOrderRepository } from "./order-repository";

function mockedDatabase() {
  const now = new Date("2026-12-05T00:00:00Z");
  let failAudit = false;
  let auditRows: Array<Record<string, unknown>> = [];
  let row: Record<string, any> = {
    id: "order-db-1", orderId: "NWL-ORD-0123456789abcdef0123456789abcdef0123456789abcdef",
    status: OrderRequestStatus.REQUEST_SUBMITTED, paymentStatus: PaymentStatus.UNPAID,
    customerId: "customer-1", customer: { id: "customer-1", fullName: "Test Buyer", email: "buyer@example.test", phone: "9876543210", company: null, deliveryAddress: "1 Test Road", city: "Pune", state: "MH", pinCode: "411001" },
    recipientName: "Test Buyer", recipientEmail: "buyer@example.test", recipientPhone: "9876543210", company: null,
    deliveryAddress: "1 Test Road", city: "Pune", state: "MH", pinCode: "411001", preferredContactMethod: "email", customerInstructions: null,
    totalQuantity: 1, estimatedSubtotal: 1198, shippingFee: 0, grandTotal: 1198,
    paymentPolicyNote: "Manual payment only.", estimatedReviewHours: 24, quotationId: null,
    createdAt: now, updatedAt: now, items: [], statusHistory: [], internalNotes: [], payments: [], tracking: null,
  };
  const client = {
    async $transaction<T>(work: (tx: any) => Promise<T>): Promise<T> {
      const draft: Record<string, any> = { ...row, payments: [...row.payments], statusHistory: [...row.statusHistory] };
      const draftAudits = [...auditRows];
      const tx = {
        orderRequest: {
          findUnique: async ({ include }: any) => include ? draft : ({
            id: draft.id, status: draft.status, paymentStatus: draft.paymentStatus,
            grandTotal: draft.grandTotal, payments: draft.payments.map((payment: any) => ({
              idempotencyKey: payment.idempotencyKey, amount: payment.amount,
              method: payment.method, transactionRef: payment.transactionRef, status: payment.status,
            })),
          }),
          update: async ({ data }: any) => {
            if (data.paymentStatus) draft.paymentStatus = data.paymentStatus;
            if (data.status) draft.status = data.status;
            if (data.payments?.create) draft.payments.unshift({ id: `payment-${draft.payments.length + 1}`, ...data.payments.create, createdAt: now });
            if (data.statusHistory?.create) draft.statusHistory.push({ ...data.statusHistory.create, timestamp: now });
            return draft;
          },
        },
        auditLog: {
          create: async ({ data }: any) => {
            if (failAudit) throw new Error("simulated audit persistence failure");
            draftAudits.push(data);
            return { id: `audit-${draftAudits.length}` };
          },
        },
      };
      const result = await work(tx);
      row = draft;
      auditRows = draftAudits;
      return result;
    },
  };
  return {
    client,
    get row() { return row; },
    get audits() { return auditRows; },
    setFailAudit(value: boolean) { failAudit = value; },
  };
}

async function run() {
  const db = mockedDatabase();
  const repository = new PrismaOrderRepository(() => db.client as never);
  const orderId = "NWL-ORD-0123456789abcdef0123456789abcdef0123456789abcdef";
  const actorAdminId = "admin-billing-1";

  const reviewed = await repository.updateOrderStatus({
    orderId, status: "Under Review", note: "Reviewed", updatedBy: "Workshop Admin", actorAdminId,
  });
  assert.equal(reviewed?.status, "Under Review");
  assert.equal(db.audits.length, 1);
  db.setFailAudit(true);
  await assert.rejects(repository.updateOrderStatus({
    orderId, status: "Awaiting Customer Confirmation", updatedBy: "Workshop Admin", actorAdminId,
  }));
  assert.equal(db.row.status, OrderRequestStatus.UNDER_REVIEW, "Status change rolls back if its audit row fails.");
  assert.equal(db.audits.length, 1);
  db.setFailAudit(false);

  const partial = await repository.updatePaymentStatus({
    orderId, paymentStatus: "Partially Paid", amount: 500, method: "UPI", transactionRef: "UPI-1",
    idempotencyKey: "payment-idempotency-001", updatedBy: "Billing Admin", actorAdminId,
  });
  assert.equal(partial?.paymentStatus, "Partially Paid");
  assert.equal(partial?.payments?.length, 1);
  assert.equal(db.audits.length, 2);
  assert.equal(db.audits[0].adminId, actorAdminId);

  const retry = await repository.updatePaymentStatus({
    orderId, paymentStatus: "Partially Paid", amount: 500, method: "UPI", transactionRef: "UPI-1",
    idempotencyKey: "payment-idempotency-001", updatedBy: "Billing Admin", actorAdminId,
  });
  assert.equal(retry?.payments?.length, 1, "Retry returns the existing ledger entry.");
  assert.equal(db.audits.length, 2, "Retry does not duplicate the audit event.");

  await assert.rejects(repository.updatePaymentStatus({
    orderId, paymentStatus: "Partially Paid", amount: 400, method: "UPI", transactionRef: "UPI-1",
    idempotencyKey: "payment-idempotency-001", updatedBy: "Billing Admin", actorAdminId,
  }));

  const confirmed = await repository.updatePaymentStatus({
    orderId, paymentStatus: "Payment Confirmed", amount: 698, method: "Bank Transfer", transactionRef: "BANK-1",
    idempotencyKey: "payment-idempotency-002", updatedBy: "Billing Admin", actorAdminId,
  });
  assert.equal(confirmed?.paymentStatus, "Payment Confirmed");
  assert.equal(confirmed?.payments?.length, 2);

  db.setFailAudit(true);
  await assert.rejects(repository.updatePaymentStatus({
    orderId, paymentStatus: "Refunded", amount: 1198, method: "Bank Transfer", transactionRef: "REFUND-1",
    idempotencyKey: "payment-idempotency-refund", updatedBy: "Billing Admin", actorAdminId,
  }));
  assert.equal(db.row.paymentStatus, PaymentStatus.PAYMENT_CONFIRMED);
  assert.equal(db.row.payments.length, 2, "Audit failure rolls back the payment and status writes.");
  assert.equal(db.audits.length, 3);

  db.setFailAudit(false);
  const refunded = await repository.updatePaymentStatus({
    orderId, paymentStatus: "Refunded", amount: 1198, method: "Bank Transfer", transactionRef: "REFUND-1",
    idempotencyKey: "payment-idempotency-refund", updatedBy: "Billing Admin", actorAdminId,
  });
  assert.equal(refunded?.paymentStatus, "Refunded");
  assert.equal(refunded?.payments?.length, 3);
  assert.equal(db.audits.length, 4);
  console.log("Mocked payment transaction/idempotency tests passed.");
}

void run();
