import { sanitizeString, ValidationResult } from "./contact-schema";
import type { CreateOrderRequestPayload } from "@/types/order";

export interface ValidatedOrderItemInput {
  productId: string;
  quantity: number;
  selectedColor?: string;
}

export interface ValidatedOrderRequestInput extends CreateOrderRequestPayload {
  items: ValidatedOrderItemInput[];
  idempotencyKey?: string;
}

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,100}$/;
const IDEMPOTENCY_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(email) && email.length <= 150;
}

export function isValidPhone(phone: string): boolean {
  const cleaned = phone.replace(/[\s\-\(\)\+]/g, "");
  return cleaned.length >= 10 && cleaned.length <= 15 && /^\d+$/.test(cleaned);
}

export function isValidPinCode(pin: string): boolean {
  const cleaned = pin.replace(/\s/g, "");
  return /^\d{6}$/.test(cleaned);
}

/**
 * Validates and sanitizes incoming checkout order request payloads.
 * Strictly ignores any client-supplied unit prices, subtotals, totals, or statuses.
 */
export function validateOrderRequestPayload(
  raw: unknown,
  headerIdempotencyKey?: string | null
): ValidationResult<ValidatedOrderRequestInput> & { firstError?: string } {
  if (!raw || typeof raw !== "object") {
    return {
      success: false,
      firstError: "Validation failed: Invalid request payload format.",
      errors: { form: "Invalid request payload format." },
    };
  }

  const body = raw as Record<string, unknown>;
  const errors: Record<string, string> = {};

  const rawCustomer = body.customer;
  if (!rawCustomer || typeof rawCustomer !== "object") {
    return {
      success: false,
      firstError: "Validation failed: Customer details are required.",
      errors: { customer: "Missing customer details." },
    };
  }

  const cust = rawCustomer as Record<string, unknown>;
  const fullName = sanitizeString(cust.fullName);
  if (!fullName || fullName.length < 2 || fullName.length > 100) {
    errors.fullName =
      "Validation failed: Please provide your full name (2–100 characters).";
  }

  const email = sanitizeString(cust.email).toLowerCase();
  if (!email || !isValidEmail(email)) {
    errors.email = "Validation failed: Please provide a valid email address.";
  }

  const phone = sanitizeString(cust.phone);
  if (!phone || !isValidPhone(phone)) {
    errors.phone =
      "Validation failed: Please provide a valid 10-digit phone number.";
  }

  const deliveryAddress = sanitizeString(cust.deliveryAddress);
  if (!deliveryAddress || deliveryAddress.length < 5 || deliveryAddress.length > 300) {
    errors.deliveryAddress =
      "Validation failed: Please provide a complete delivery address (5–300 characters).";
  }

  const city = sanitizeString(cust.city);
  if (!city || city.length < 2 || city.length > 100) {
    errors.city = "Validation failed: Please provide your city.";
  }

  const state = sanitizeString(cust.state);
  if (!state || state.length < 2 || state.length > 100) {
    errors.state = "Validation failed: Please provide your state.";
  }

  const pinCode = sanitizeString(cust.pinCode).replace(/\s/g, "");
  if (!pinCode || !isValidPinCode(pinCode)) {
    errors.pinCode = "Validation failed: Please provide a valid 6-digit PIN code.";
  }

  const company = sanitizeString(cust.company);
  if (company.length > 120) {
    errors.company = "Validation failed: Company name cannot exceed 120 characters.";
  }

  const rawContactMethod = sanitizeString(cust.preferredContactMethod).toLowerCase();
  const preferredContactMethod: "whatsapp" | "phone" | "email" =
    rawContactMethod === "phone" || rawContactMethod === "email"
      ? rawContactMethod
      : "whatsapp";

  const instructions = sanitizeString(cust.instructions);
  if (instructions.length > 1000) {
    errors.instructions =
      "Validation failed: Special instructions cannot exceed 1,000 characters.";
  }

  if (Object.keys(errors).length > 0) {
    return {
      success: false,
      firstError: Object.values(errors)[0],
      errors,
    };
  }

  // Validate line items
  if (!Array.isArray(body.items) || body.items.length === 0) {
    return {
      success: false,
      firstError: "Validation failed: Cart has no items to create an order request.",
      errors: { items: "Empty items list." },
    };
  }

  if (body.items.length > 50) {
    return {
      success: false,
      firstError: "Validation failed: Maximum 50 line items per order request.",
      errors: { items: "Too many line items." },
    };
  }

  const validatedItems: ValidatedOrderItemInput[] = [];
  for (let i = 0; i < body.items.length; i++) {
    const item = body.items[i];
    if (!item || typeof item !== "object") {
      return {
        success: false,
        firstError: `Validation failed: Invalid item entry at position ${i + 1}.`,
        errors: { items: "Invalid item entry." },
      };
    }

    const row = item as Record<string, unknown>;
    const productId = sanitizeString(row.productId);
    if (!productId || !ID_PATTERN.test(productId)) {
      return {
        success: false,
        firstError: `Validation failed: Invalid product identifier at item ${i + 1}.`,
        errors: { items: "Invalid productId." },
      };
    }

    const rawQty = row.quantity;
    if (
      typeof rawQty !== "number" ||
      !Number.isInteger(rawQty) ||
      rawQty < 1 ||
      rawQty > 100
    ) {
      return {
        success: false,
        firstError: `Validation failed: Invalid quantity for product "${productId}". Expected an integer between 1 and 100.`,
        errors: { items: "Invalid quantity." },
      };
    }

    const selectedColor = sanitizeString(row.selectedColor);
    if (selectedColor.length > 80) {
      return {
        success: false,
        firstError: `Validation failed: Selected color for "${productId}" is too long.`,
        errors: { items: "Invalid selectedColor." },
      };
    }

    validatedItems.push({
      productId,
      quantity: rawQty,
      selectedColor: selectedColor || undefined,
    });
  }

  // Optional idempotency key from header or payload
  const rawKey = sanitizeString(headerIdempotencyKey ?? body.idempotencyKey);
  let idempotencyKey: string | undefined;
  if (rawKey) {
    if (!IDEMPOTENCY_PATTERN.test(rawKey)) {
      return {
        success: false,
        firstError: "Validation failed: Invalid idempotency key format.",
        errors: { idempotencyKey: "Invalid idempotency key." },
      };
    }
    idempotencyKey = rawKey;
  }

  return {
    success: true,
    data: {
      customer: {
        fullName,
        email,
        phone,
        company: company || undefined,
        deliveryAddress,
        city,
        state,
        pinCode,
        preferredContactMethod,
        instructions: instructions || undefined,
      },
      items: validatedItems,
      idempotencyKey,
    },
  };
}
