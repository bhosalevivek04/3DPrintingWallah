import { sanitizeString, type ValidationResult } from "./contact-schema";
import {
  isManualPaymentMethod,
  mapDomainOrderStatusToPrisma,
  mapDomainPaymentStatusToPrisma,
} from "@/lib/repositories/order-repository";
import type { OrderRequestStatus, PaymentStatus } from "@/types/order";

export const ORDER_ID_PARAM_PATTERN = /^[a-zA-Z0-9_-]{4,64}$/;

export interface ValidatedOrderStatusInput {
  status: OrderRequestStatus | string;
  note?: string;
}

export interface ValidatedOrderPaymentInput {
  paymentStatus: PaymentStatus | string;
  note?: string;
  method?: string;
  transactionRef?: string;
  amount?: number;
  idempotencyKey?: string;
}

export interface ValidatedInternalNoteInput {
  content: string;
}

export function validateUpdateOrderStatusPayload(
  raw: unknown
): ValidationResult<ValidatedOrderStatusInput> & { firstError?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      success: false,
      firstError: "Invalid JSON payload for order status update.",
      errors: { form: "Invalid JSON payload." },
    };
  }

  const body = raw as Record<string, unknown>;
  const errors: Record<string, string> = {};

  const statusRaw = sanitizeString(body.status);
  if (!statusRaw || !mapDomainOrderStatusToPrisma(statusRaw)) {
    errors.status = "A valid 12-step order lifecycle status is required.";
  }

  let note: string | undefined;
  if (body.note !== undefined && body.note !== null) {
    const cleanNote = sanitizeString(body.note);
    if (cleanNote.length > 500) {
      errors.note = "Status update note cannot exceed 500 characters.";
    } else if (cleanNote) {
      note = cleanNote;
    }
  }

  const firstError = Object.values(errors)[0];
  if (firstError) {
    return { success: false, firstError, errors };
  }

  return {
    success: true,
    data: { status: statusRaw, note },
    errors: {},
  };
}

export function validateUpdatePaymentStatusPayload(
  raw: unknown
): ValidationResult<ValidatedOrderPaymentInput> & { firstError?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      success: false,
      firstError: "Invalid JSON payload for payment status update.",
      errors: { form: "Invalid JSON payload." },
    };
  }

  const body = raw as Record<string, unknown>;
  const errors: Record<string, string> = {};

  const paymentRaw = sanitizeString(body.paymentStatus);
  if (!paymentRaw || !mapDomainPaymentStatusToPrisma(paymentRaw)) {
    errors.paymentStatus =
      "Payment status must be one of: Unpaid, Awaiting Payment, Partially Paid, Payment Confirmed, or Refunded.";
  }

  let note: string | undefined;
  if (body.note !== undefined && body.note !== null) {
    const cleanNote = sanitizeString(body.note);
    if (cleanNote.length > 500) {
      errors.note = "Payment note cannot exceed 500 characters.";
    } else if (cleanNote) {
      note = cleanNote;
    }
  }

  let method: string | undefined;
  if (body.method !== undefined && body.method !== null) {
    const cleanMethod = sanitizeString(body.method);
    if (cleanMethod.length > 64) {
      errors.method = "Payment method cannot exceed 64 characters.";
    } else if (cleanMethod) {
      if (!isManualPaymentMethod(cleanMethod)) errors.method = "Payment method must be UPI, bank transfer, manual cash, cash, or NEFT/IMPS.";
      else method = cleanMethod;
    }
  }

  let transactionRef: string | undefined;
  if (body.transactionRef !== undefined && body.transactionRef !== null) {
    const cleanRef = sanitizeString(body.transactionRef);
    if (cleanRef.length > 120) {
      errors.transactionRef = "Transaction reference cannot exceed 120 characters.";
    } else if (cleanRef) {
      transactionRef = cleanRef;
    }
  }

  let amount: number | undefined;
  if (body.amount !== undefined && body.amount !== null && body.amount !== "") {
    const parsed = Number(body.amount);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 99_999_999.99 || Math.abs(parsed * 100 - Math.round(parsed * 100)) > 1e-8) {
      errors.amount = "Payment amount must be greater than ₹0 and within the supported INR limit.";
    } else {
      amount = Math.round(parsed * 100) / 100;
    }
  }

  let idempotencyKey: string | undefined;
  if (body.idempotencyKey !== undefined && body.idempotencyKey !== null) {
    const key = sanitizeString(body.idempotencyKey);
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(key)) errors.idempotencyKey = "A valid payment idempotency key is required.";
    else idempotencyKey = key;
  }

  const isLedgerPayment = ["Partially Paid", "Payment Confirmed", "Refunded", "PARTIALLY_PAID", "PAYMENT_CONFIRMED", "REFUNDED"].includes(paymentRaw);
  if (isLedgerPayment && amount === undefined) errors.amount = "Enter the INR amount being recorded.";
  if (isLedgerPayment && !idempotencyKey) errors.idempotencyKey = "A payment idempotency key is required.";
  if (!isLedgerPayment && (amount !== undefined || idempotencyKey || transactionRef)) errors.form = "Payment details require a payment, partial payment, or refund status.";

  const firstError = Object.values(errors)[0];
  if (firstError) {
    return { success: false, firstError, errors };
  }

  return {
    success: true,
    data: {
      paymentStatus: paymentRaw,
      note,
      method,
      transactionRef,
      amount,
      idempotencyKey,
    },
    errors: {},
  };
}

export function validateAddInternalNotePayload(
  raw: unknown
): ValidationResult<ValidatedInternalNoteInput> & { firstError?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      success: false,
      firstError: "Invalid JSON payload for internal note.",
      errors: { form: "Invalid JSON payload." },
    };
  }

  const body = raw as Record<string, unknown>;
  const content = sanitizeString(body.content);

  if (!content || content.length < 2 || content.length > 1000) {
    const msg = "Internal note must be between 2 and 1000 characters.";
    return {
      success: false,
      firstError: msg,
      errors: { content: msg },
    };
  }

  return {
    success: true,
    data: { content },
    errors: {},
  };
}
