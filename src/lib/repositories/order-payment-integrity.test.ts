import assert from "node:assert/strict";
import { OrderRequestStatus, PaymentStatus } from "@prisma/client";
import {
  canTransitionOrderStatus,
  canTransitionPaymentStatus,
  sameIdempotentPaymentRequest,
  validatePaymentLedgerChange,
} from "./order-repository";
import { validateUpdatePaymentStatusPayload } from "@/lib/validations/admin-order-schema";
import { RepositoryError } from "./mappers";

function expectRepoError(run: () => unknown, code: string) {
  assert.throws(run, (error: unknown) => error instanceof RepositoryError && error.code === code);
}

assert.equal(canTransitionOrderStatus(OrderRequestStatus.REQUEST_SUBMITTED, OrderRequestStatus.UNDER_REVIEW), true);
assert.equal(canTransitionOrderStatus(OrderRequestStatus.REQUEST_SUBMITTED, OrderRequestStatus.SHIPPED), false);
assert.equal(canTransitionOrderStatus(OrderRequestStatus.DELIVERED, OrderRequestStatus.CANCELLED), false);

assert.equal(canTransitionPaymentStatus(PaymentStatus.UNPAID, PaymentStatus.PAYMENT_CONFIRMED), true);
assert.equal(canTransitionPaymentStatus(PaymentStatus.REFUNDED, PaymentStatus.PAYMENT_CONFIRMED), false);

const missingPaymentDetails = validateUpdatePaymentStatusPayload({ paymentStatus: "Payment Confirmed" });
assert.equal(missingPaymentDetails.success, false);
const invalidAmount = validateUpdatePaymentStatusPayload({
  paymentStatus: "Payment Confirmed", amount: 0, idempotencyKey: "idempotency-key-123456",
});
assert.equal(invalidAmount.success, false);
const validAmount = validateUpdatePaymentStatusPayload({
  paymentStatus: "Payment Confirmed", amount: "1198.50", idempotencyKey: "idempotency-key-123456",
});
assert.equal(validAmount.success, true);
if (validAmount.success && validAmount.data) assert.equal(validAmount.data.amount, 1198.5);
assert.equal(validateUpdatePaymentStatusPayload({
  paymentStatus: "Payment Confirmed", amount: 1198.501, idempotencyKey: "idempotency-key-123456",
}).success, false);
assert.equal(validateUpdatePaymentStatusPayload({
  paymentStatus: "Payment Confirmed", amount: 1198.5, idempotencyKey: "idempotency-key-123456", method: "Razorpay",
}).success, false);

assert.equal(validatePaymentLedgerChange({
  currentStatus: PaymentStatus.PARTIALLY_PAID,
  nextStatus: PaymentStatus.PAYMENT_CONFIRMED,
  totalCents: 119850,
  settledCents: 50000,
  amountCents: 69850,
}), true);
expectRepoError(() => validatePaymentLedgerChange({
  currentStatus: PaymentStatus.PARTIALLY_PAID,
  nextStatus: PaymentStatus.PAYMENT_CONFIRMED,
  totalCents: 119850,
  settledCents: 50000,
  amountCents: 70000,
}), "VALIDATION_ERROR");
expectRepoError(() => validatePaymentLedgerChange({
  currentStatus: PaymentStatus.PAYMENT_CONFIRMED,
  nextStatus: PaymentStatus.PARTIALLY_PAID,
  totalCents: 119850,
  settledCents: 119850,
  amountCents: 100,
}), "CONFLICT");
assert.equal(validatePaymentLedgerChange({
  currentStatus: PaymentStatus.PAYMENT_CONFIRMED,
  nextStatus: PaymentStatus.REFUNDED,
  totalCents: 119850,
  settledCents: 119850,
  amountCents: 119850,
}), true);

const duplicatePayment = {
  status: PaymentStatus.PAYMENT_CONFIRMED,
  amount: "1198.50",
  method: "UPI",
  transactionRef: "UPI-REF-1",
};
assert.equal(sameIdempotentPaymentRequest(duplicatePayment, {
  status: PaymentStatus.PAYMENT_CONFIRMED, amount: 1198.5, method: "UPI", transactionRef: "UPI-REF-1",
}), true);
assert.equal(sameIdempotentPaymentRequest(duplicatePayment, {
  status: PaymentStatus.PAYMENT_CONFIRMED, amount: 100, method: "UPI", transactionRef: "UPI-REF-1",
}), false);

console.log("Order/payment integrity focused tests passed.");
