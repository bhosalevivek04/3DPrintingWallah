import {
  Prisma,
  PrismaClient,
  CourierName as PrismaCourierName,
  OrderRequestStatus as PrismaOrderRequestStatus,
  PaymentStatus as PrismaPaymentStatus,
  ProductAvailability as PrismaProductAvailability,
} from "@prisma/client";
import { generatePublicTrackingReference } from "@/lib/tracking/public-tracking";
import { getPrismaClient } from "@/lib/db/prisma";
import type {
  OrderPaymentRecord,
  OrderRequest,
  OrderRequestStatus,
  PaymentStatus,
} from "@/types/order";
import type { CartItem } from "@/types/cart";
import type { ValidatedOrderRequestInput } from "@/lib/validations/order-schema";
import {
  RepositoryError,
  assertServerContext,
  decimalToNumber,
  mapCategoryToProductCategory,
  mapPrismaAvailabilityToDomain,
  normalizePagination,
  throwSanitizedRepositoryError,
} from "./mappers";

const ORDER_INCLUDE = {
  customer: true,
  items: {
    include: {
      product: {
        select: {
          id: true,
          sku: true,
          slug: true,
          availability: true,
        },
      },
    },
    orderBy: [{ id: "asc" as const }],
  },
  statusHistory: {
    orderBy: [{ timestamp: "asc" as const }],
  },
  internalNotes: {
    include: {
      author: {
        select: {
          id: true,
          name: true,
          role: true,
        },
      },
    },
    orderBy: [{ createdAt: "asc" as const }],
  },
  payments: {
    orderBy: [{ createdAt: "desc" as const }],
  },
  tracking: true,
} satisfies Prisma.OrderRequestInclude;

type PrismaOrderWithRelations = Prisma.OrderRequestGetPayload<{
  include: typeof ORDER_INCLUDE;
}>;

const DEDUPLICATION_WINDOW_MS = 120 * 1000; // 2 minutes for accidental duplicate clicks

const globalIdempotency = globalThis as unknown as {
  __orderIdempotencyCache?: Map<string, { orderId: string; expiresAt: number }>;
};

if (!globalIdempotency.__orderIdempotencyCache) {
  globalIdempotency.__orderIdempotencyCache = new Map();
}

export interface CreateOrderResult {
  order: OrderRequest;
  isDuplicate: boolean;
}

export interface CreateOrderOptions {
  idempotencyKey?: string;
  /**
   * Internal hook exclusively for automated transaction rollback verification tests.
   */
  _simulateFailureAfterInsertForTest?: boolean;
}

export interface PublicOrderTrackingRecord {
  orderId: string;
  customerEmail: string;
  status: OrderRequestStatus;
  createdAt: number;
  updatedAt: number;
  estimatedReviewHours: number;
  tracking: {
    courierName: string | null;
    trackingNumber: string | null;
    dispatchDate: number | null;
    estimatedDeliveryDate: number | null;
  } | null;
}

export function mapPrismaOrderStatusToDomain(
  status: PrismaOrderRequestStatus
): OrderRequestStatus {
  switch (status) {
    case PrismaOrderRequestStatus.REQUEST_SUBMITTED:
      return "Request Submitted";
    case PrismaOrderRequestStatus.UNDER_REVIEW:
      return "Under Review";
    case PrismaOrderRequestStatus.AWAITING_CUSTOMER_CONFIRMATION:
      return "AWAITING_CUSTOMER_CONFIRMATION" as never as OrderRequestStatus; // fallback handled below
    case PrismaOrderRequestStatus.QUOTATION_SENT:
      return "Quotation Sent";
    case PrismaOrderRequestStatus.AWAITING_PAYMENT:
      return "Awaiting Payment";
    case PrismaOrderRequestStatus.PAYMENT_CONFIRMED:
      return "Payment Confirmed";
    case PrismaOrderRequestStatus.PROCESSING_IN_PRODUCTION:
      return "Processing / In Production";
    case PrismaOrderRequestStatus.QUALITY_CHECK:
      return "Quality Check";
    case PrismaOrderRequestStatus.READY_FOR_DISPATCH:
      return "Ready for Dispatch";
    case PrismaOrderRequestStatus.SHIPPED:
      return "Shipped";
    case PrismaOrderRequestStatus.DELIVERED:
      return "Delivered";
    case PrismaOrderRequestStatus.CANCELLED:
      return "Cancelled";
  }
}

function normalizeOrderStatus(status: PrismaOrderRequestStatus): OrderRequestStatus {
  if (status === PrismaOrderRequestStatus.AWAITING_CUSTOMER_CONFIRMATION) {
    return "Awaiting Customer Confirmation";
  }
  return mapPrismaOrderStatusToDomain(status);
}

function mapPrismaCourierName(courier?: PrismaCourierName): string | undefined {
  if (!courier) return undefined;
  switch (courier) {
    case PrismaCourierName.DELHIVERY:
      return "Delhivery";
    case PrismaCourierName.BLUEDART:
      return "BlueDart";
    case PrismaCourierName.DTDC:
      return "DTDC";
    case PrismaCourierName.INDIA_POST:
      return "India Post Speed Post";
    case PrismaCourierName.LOCAL_COURIER:
      return "Dunzo / Local Courier";
    case PrismaCourierName.WORKSHOP_DIRECT:
      return "Standard Workshop Delivery";
  }
}

export function mapPrismaPaymentStatusToDomain(
  status: PrismaPaymentStatus
): PaymentStatus {
  switch (status) {
    case PrismaPaymentStatus.UNPAID:
      return "Unpaid";
    case PrismaPaymentStatus.AWAITING_PAYMENT:
      return "Awaiting Payment";
    case PrismaPaymentStatus.PARTIALLY_PAID:
      return "Partially Paid";
    case PrismaPaymentStatus.PAYMENT_CONFIRMED:
      return "Payment Confirmed";
    case PrismaPaymentStatus.REFUNDED:
      return "Refunded";
  }
}

export function mapDomainOrderStatusToPrisma(
  status: OrderRequestStatus | string
): PrismaOrderRequestStatus | undefined {
  switch (status) {
    case "REQUEST_SUBMITTED":
    case "Request Submitted":
      return PrismaOrderRequestStatus.REQUEST_SUBMITTED;
    case "UNDER_REVIEW":
    case "Under Review":
    case "Under Workshop Review":
      return PrismaOrderRequestStatus.UNDER_REVIEW;
    case "AWAITING_CUSTOMER_CONFIRMATION":
    case "Awaiting Customer Confirmation":
      return PrismaOrderRequestStatus.AWAITING_CUSTOMER_CONFIRMATION;
    case "QUOTATION_SENT":
    case "Quotation Sent":
      return PrismaOrderRequestStatus.QUOTATION_SENT;
    case "AWAITING_PAYMENT":
    case "Awaiting Payment":
      return PrismaOrderRequestStatus.AWAITING_PAYMENT;
    case "PAYMENT_CONFIRMED":
    case "Payment Confirmed":
    case "Confirmed & Payment Arranged":
      return PrismaOrderRequestStatus.PAYMENT_CONFIRMED;
    case "PROCESSING_IN_PRODUCTION":
    case "Processing / In Production":
    case "In Production":
      return PrismaOrderRequestStatus.PROCESSING_IN_PRODUCTION;
    case "QUALITY_CHECK":
    case "Quality Check":
      return PrismaOrderRequestStatus.QUALITY_CHECK;
    case "READY_FOR_DISPATCH":
    case "Ready for Dispatch":
      return PrismaOrderRequestStatus.READY_FOR_DISPATCH;
    case "SHIPPED":
    case "Shipped":
      return PrismaOrderRequestStatus.SHIPPED;
    case "DELIVERED":
    case "Delivered":
    case "Completed":
      return PrismaOrderRequestStatus.DELIVERED;
    case "CANCELLED":
    case "Cancelled":
      return PrismaOrderRequestStatus.CANCELLED;
    default:
      return undefined;
  }
}

const ORDER_STATUS_TRANSITIONS: Record<PrismaOrderRequestStatus, readonly PrismaOrderRequestStatus[]> = {
  REQUEST_SUBMITTED: [PrismaOrderRequestStatus.UNDER_REVIEW, PrismaOrderRequestStatus.CANCELLED],
  UNDER_REVIEW: [PrismaOrderRequestStatus.AWAITING_CUSTOMER_CONFIRMATION, PrismaOrderRequestStatus.QUOTATION_SENT, PrismaOrderRequestStatus.AWAITING_PAYMENT, PrismaOrderRequestStatus.CANCELLED],
  AWAITING_CUSTOMER_CONFIRMATION: [PrismaOrderRequestStatus.UNDER_REVIEW, PrismaOrderRequestStatus.QUOTATION_SENT, PrismaOrderRequestStatus.CANCELLED],
  QUOTATION_SENT: [PrismaOrderRequestStatus.AWAITING_CUSTOMER_CONFIRMATION, PrismaOrderRequestStatus.AWAITING_PAYMENT, PrismaOrderRequestStatus.CANCELLED],
  AWAITING_PAYMENT: [PrismaOrderRequestStatus.PAYMENT_CONFIRMED, PrismaOrderRequestStatus.CANCELLED],
  PAYMENT_CONFIRMED: [PrismaOrderRequestStatus.PROCESSING_IN_PRODUCTION, PrismaOrderRequestStatus.CANCELLED],
  PROCESSING_IN_PRODUCTION: [PrismaOrderRequestStatus.QUALITY_CHECK, PrismaOrderRequestStatus.CANCELLED],
  QUALITY_CHECK: [PrismaOrderRequestStatus.PROCESSING_IN_PRODUCTION, PrismaOrderRequestStatus.READY_FOR_DISPATCH, PrismaOrderRequestStatus.CANCELLED],
  READY_FOR_DISPATCH: [PrismaOrderRequestStatus.QUALITY_CHECK, PrismaOrderRequestStatus.SHIPPED, PrismaOrderRequestStatus.CANCELLED],
  SHIPPED: [PrismaOrderRequestStatus.DELIVERED],
  DELIVERED: [],
  CANCELLED: [],
};

export function canTransitionOrderStatus(current: PrismaOrderRequestStatus, next: PrismaOrderRequestStatus): boolean {
  return ORDER_STATUS_TRANSITIONS[current].includes(next);
}

export function canTransitionPaymentStatus(current: PrismaPaymentStatus, next: PrismaPaymentStatus): boolean {
  const allowed: Record<PrismaPaymentStatus, readonly PrismaPaymentStatus[]> = {
    UNPAID: [PrismaPaymentStatus.AWAITING_PAYMENT, PrismaPaymentStatus.PARTIALLY_PAID, PrismaPaymentStatus.PAYMENT_CONFIRMED],
    AWAITING_PAYMENT: [PrismaPaymentStatus.UNPAID, PrismaPaymentStatus.PARTIALLY_PAID, PrismaPaymentStatus.PAYMENT_CONFIRMED],
    PARTIALLY_PAID: [PrismaPaymentStatus.PARTIALLY_PAID, PrismaPaymentStatus.PAYMENT_CONFIRMED, PrismaPaymentStatus.REFUNDED],
    PAYMENT_CONFIRMED: [PrismaPaymentStatus.REFUNDED],
    REFUNDED: [],
  };
  return current === next ? next === PrismaPaymentStatus.PARTIALLY_PAID : allowed[current].includes(next);
}

export function validatePaymentLedgerChange(input: {
  currentStatus: PrismaPaymentStatus;
  nextStatus: PrismaPaymentStatus;
  totalCents: number;
  settledCents: number;
  amountCents: number;
}): boolean {
  if (!canTransitionPaymentStatus(input.currentStatus, input.nextStatus)) {
    throw new RepositoryError("This payment status transition is not allowed.", "CONFLICT");
  }
  const recordsPayment = input.nextStatus === PrismaPaymentStatus.PARTIALLY_PAID || input.nextStatus === PrismaPaymentStatus.PAYMENT_CONFIRMED || input.nextStatus === PrismaPaymentStatus.REFUNDED;
  if (recordsPayment && input.amountCents <= 0) throw new RepositoryError("Payment amount must be greater than ₹0.", "VALIDATION_ERROR");
  if (input.nextStatus === PrismaPaymentStatus.PARTIALLY_PAID || input.nextStatus === PrismaPaymentStatus.PAYMENT_CONFIRMED) {
    if (input.settledCents + input.amountCents > input.totalCents) throw new RepositoryError("Payment amount exceeds the outstanding order balance.", "VALIDATION_ERROR");
    const resultingBalance = input.settledCents + input.amountCents;
    if (input.nextStatus === PrismaPaymentStatus.PARTIALLY_PAID && resultingBalance >= input.totalCents) throw new RepositoryError("Use Payment Confirmed when this payment settles the full order balance.", "VALIDATION_ERROR");
    if (input.nextStatus === PrismaPaymentStatus.PAYMENT_CONFIRMED && resultingBalance !== input.totalCents) throw new RepositoryError("Confirmed payment must settle the full remaining order balance.", "VALIDATION_ERROR");
  }
  if (input.nextStatus === PrismaPaymentStatus.REFUNDED && input.amountCents !== input.settledCents) throw new RepositoryError("Refund amount must equal the currently settled order balance.", "VALIDATION_ERROR");
  return recordsPayment;
}

export function sameIdempotentPaymentRequest(
  existing: { status: PrismaPaymentStatus; amount: unknown; method: string; transactionRef: string | null },
  requested: { status: PrismaPaymentStatus; amount: number; method?: string; transactionRef?: string }
): boolean {
  return existing.status === requested.status && Number(existing.amount) === requested.amount &&
    existing.method === (requested.method?.trim() || "Manual / UPI") &&
    existing.transactionRef === (requested.transactionRef?.trim() || null);
}

export function isManualPaymentMethod(method: string | undefined): boolean {
  if (!method) return true;
  return new Set(["upi", "bank transfer", "manual cash", "cash", "manual / upi", "neft/imps"]).has(method.trim().toLowerCase());
}

export function mapDomainPaymentStatusToPrisma(
  status: PaymentStatus | string
): PrismaPaymentStatus | undefined {
  switch (status) {
    case "UNPAID":
    case "Unpaid":
      return PrismaPaymentStatus.UNPAID;
    case "AWAITING_PAYMENT":
    case "Awaiting Payment":
      return PrismaPaymentStatus.AWAITING_PAYMENT;
    case "PARTIALLY_PAID":
    case "Partially Paid":
      return PrismaPaymentStatus.PARTIALLY_PAID;
    case "PAYMENT_CONFIRMED":
    case "Payment Confirmed":
      return PrismaPaymentStatus.PAYMENT_CONFIRMED;
    case "REFUNDED":
    case "Refunded":
      return PrismaPaymentStatus.REFUNDED;
    default:
      return undefined;
  }
}

export type AdminOrderSortOption =
  | "newest"
  | "oldest"
  | "amount-high"
  | "amount-low";

export interface AdminOrderListOptions {
  q?: string;
  status?: OrderRequestStatus | string;
  paymentStatus?: PaymentStatus | string;
  sort?: AdminOrderSortOption;
  page?: number;
  pageSize?: number;
}

export interface AdminOrderListSummary {
  totalCount: number;
  pendingReviewCount: number;
  inProductionCount: number;
  confirmedRevenue: number;
}

export interface AdminOrderListResult {
  orders: OrderRequest[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: AdminOrderListSummary;
}

function generateCandidateOrderId(): string {
  return generatePublicTrackingReference("NWL-ORD");
}

function buildItemSignature(
  items: Array<{ productId: string; quantity: number; selectedColor?: string | null }>
): string {
  return [...items]
    .map(
      (i) =>
        `${i.productId}:${i.quantity}:${(i.selectedColor || "Standard Finish").trim().toLowerCase()}`
    )
    .sort()
    .join("|");
}

function normalizeContactMethod(
  raw?: string | null
): "whatsapp" | "phone" | "email" {
  if (raw === "phone" || raw === "email" || raw === "whatsapp") {
    return raw;
  }
  return "whatsapp";
}

function mapPrismaOrderToDomain(row: PrismaOrderWithRelations): OrderRequest {
  const mappedItems: CartItem[] = row.items.map((item) => ({
    productId: item.productId,
    sku: item.sku ?? item.product?.sku ?? undefined,
    slug: item.product?.slug || item.productId,
    name: item.name,
    category: mapCategoryToProductCategory(item.category),
    image: item.image,
    unitPrice: decimalToNumber(item.unitPrice, 0),
    priceDisplay: item.priceDisplay,
    quantity: item.quantity,
    availability: item.product
      ? mapPrismaAvailabilityToDomain(item.product.availability)
      : "in_stock",
    maxAllowedQuantity: item.maxAllowedQuantity,
    selectedColor: item.selectedColor ?? undefined,
    material: item.material ?? undefined,
  }));

  const mappedPayments: OrderPaymentRecord[] = row.payments.map((p) => ({
    id: p.id,
    amount: decimalToNumber(p.amount, 0),
    method: p.method,
    transactionRef: p.transactionRef ?? undefined,
    status: mapPrismaPaymentStatusToDomain(p.status),
    paidAt: p.paidAt?.getTime(),
    createdAt: p.createdAt.getTime(),
  }));

  return {
    orderId: row.orderId,
    status: normalizeOrderStatus(row.status),
    paymentStatus: mapPrismaPaymentStatusToDomain(row.paymentStatus),
    customer: {
      fullName: row.recipientName ?? row.customer.fullName,
      email: row.recipientEmail ?? row.customer.email,
      phone: row.recipientPhone ?? row.customer.phone,
      company: row.company ?? row.customer.company ?? undefined,
      deliveryAddress: row.deliveryAddress ?? row.customer.deliveryAddress ?? "",
      city: row.city ?? row.customer.city ?? "",
      state: row.state ?? row.customer.state ?? "",
      pinCode: row.pinCode ?? row.customer.pinCode ?? "",
      preferredContactMethod: normalizeContactMethod(row.preferredContactMethod),
      instructions: row.customerInstructions ?? undefined,
    },
    items: mappedItems,
    totalQuantity: row.totalQuantity,
    estimatedSubtotal: decimalToNumber(row.estimatedSubtotal, 0),
    shippingFee: decimalToNumber(row.shippingFee, 0),
    grandTotal: decimalToNumber(row.grandTotal, 0),
    paymentPolicyNote: row.paymentPolicyNote,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    estimatedReviewHours: row.estimatedReviewHours,
    statusHistory: row.statusHistory.map((h) => ({
      status: normalizeOrderStatus(h.status),
      timestamp: h.timestamp.getTime(),
      note: h.note ?? undefined,
      updatedBy: h.updatedBy ?? undefined,
    })),
    internalNotes: row.internalNotes.map((n) => ({
      id: n.id,
      author: n.author.name,
      content: n.content,
      createdAt: n.createdAt.getTime(),
    })),
    payments: mappedPayments,
    quotationId: row.quotationId ?? undefined,
    trackingNumber: row.tracking?.trackingNumber ?? undefined,
    courierName: mapPrismaCourierName(row.tracking?.courierName),
    dispatchDate: row.tracking?.dispatchDate?.getTime(),
    estimatedDeliveryDate: row.tracking?.estimatedDeliveryDate?.getTime(),
  };
}

/**
 * Server-only Prisma repository for enquiry-based order requests on Neon PostgreSQL.
 * Guarantees transactional integrity, server-side pricing, quote-based exclusion,
 * and zero automatic inventory deduction on submission.
 */
export class PrismaOrderRepository {
  constructor(private readonly clientProvider: () => PrismaClient | null = getPrismaClient) {}

  private getClient(): PrismaClient {
    assertServerContext();
    const client = this.clientProvider();
    if (!client) {
      throw new RepositoryError(
        "Database connection is not configured for PrismaOrderRepository.",
        "DATABASE_UNAVAILABLE"
      );
    }
    return client;
  }

  /**
   * Creates an enquiry-based order request atomically in Neon PostgreSQL.
   * Never deducts product stockQuantity upon submission.
   */
  async createOrderRequest(
    input: ValidatedOrderRequestInput,
    options: CreateOrderOptions = {}
  ): Promise<CreateOrderResult> {
    const client = this.getClient();
    const cache = globalIdempotency.__orderIdempotencyCache!;
    const nowMs = Date.now();

    // Clean expired in-memory idempotency cache entries
    for (const [key, entry] of cache.entries()) {
      if (entry.expiresAt <= nowMs) {
        cache.delete(key);
      }
    }

    const idempotencyKey = options.idempotencyKey;

    try {
      // 1. Check DB idempotencyKey first, then same-isolate cache
      if (idempotencyKey && !options._simulateFailureAfterInsertForTest) {
        const existingByDbKey = await client.orderRequest.findUnique({
          where: { idempotencyKey },
          include: ORDER_INCLUDE,
        });
        if (existingByDbKey) {
          return {
            order: mapPrismaOrderToDomain(existingByDbKey),
            isDuplicate: true,
          };
        }

        const cached = cache.get(idempotencyKey);
        if (cached && cached.expiresAt > nowMs) {
          const existing = await client.orderRequest.findUnique({
            where: { orderId: cached.orderId },
            include: ORDER_INCLUDE,
          });
          if (existing) {
            return {
              order: mapPrismaOrderToDomain(existing),
              isDuplicate: true,
            };
          }
        }
      }

      const result = await client.$transaction(async (tx) => {
        // 2. Fetch canonical product rows directly from Neon
        const uniqueIds = Array.from(new Set(input.items.map((i) => i.productId)));
        const dbProducts = await tx.product.findMany({
          where: {
            OR: [{ id: { in: uniqueIds } }, { slug: { in: uniqueIds.map((id) => id.toLowerCase()) } }],
          },
          include: {
            category: true,
            images: {
              orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
            },
          },
        });

        const productLookup = new Map<string, (typeof dbProducts)[number]>();
        for (const p of dbProducts) {
          productLookup.set(p.id, p);
          productLookup.set(p.slug.toLowerCase(), p);
        }

        // 3. Validate each item, compute aggregated per-product quantities, and verify stock WITHOUT decrementing
        const aggregatedByProduct = new Map<string, number>();
        const normalizedLines: Array<{
          product: (typeof dbProducts)[number];
          quantity: number;
          selectedColor: string;
          maxAllowedQuantity: number;
          unitPrice: number;
        }> = [];

        for (const rawItem of input.items) {
          const canonical =
            productLookup.get(rawItem.productId) ??
            productLookup.get(rawItem.productId.toLowerCase());

          if (!canonical) {
            throw new RepositoryError(
              `Validation failed: Product with ID "${rawItem.productId}" was not found.`,
              "VALIDATION_ERROR"
            );
          }

          if (canonical.isQuoteBased || canonical.price === null) {
            throw new RepositoryError(
              `Product "${canonical.name}" requires a bespoke quotation and cannot be ordered directly via checkout. Please submit a custom 3D printing request.`,
              "VALIDATION_ERROR"
            );
          }

          if (
            (!canonical.available || canonical.availability === PrismaProductAvailability.OUT_OF_STOCK) &&
            !canonical.allowBackorders
          ) {
            throw new RepositoryError(
              `Product "${canonical.name}" is currently out of stock.`,
              "VALIDATION_ERROR"
            );
          }

          const maxAllowedQuantity =
            canonical.availability === PrismaProductAvailability.MADE_TO_ORDER ||
            !canonical.trackInventory
              ? 10
              : canonical.stockQuantity <= 0 && canonical.allowBackorders
              ? 5
              : Math.min(Math.max(0, canonical.stockQuantity), 10);

          if (maxAllowedQuantity <= 0) {
            throw new RepositoryError(
              `Product "${canonical.name}" has zero stock available for ordering.`,
              "VALIDATION_ERROR"
            );
          }

          const prevQty = aggregatedByProduct.get(canonical.id) ?? 0;
          const nextAggQty = prevQty + rawItem.quantity;
          if (nextAggQty > maxAllowedQuantity) {
            throw new RepositoryError(
              `Validation failed: Requested quantity (${nextAggQty}) for "${canonical.name}" exceeds available limit (${maxAllowedQuantity}).`,
              "VALIDATION_ERROR"
            );
          }
          aggregatedByProduct.set(canonical.id, nextAggQty);

          const unitPrice = decimalToNumber(canonical.price, 0);
          if (unitPrice <= 0) {
            throw new RepositoryError(
              `Product "${canonical.name}" does not have a valid purchasable unit price.`,
              "VALIDATION_ERROR"
            );
          }

          normalizedLines.push({
            product: canonical,
            quantity: rawItem.quantity,
            selectedColor:
              rawItem.selectedColor || canonical.colors[0] || "Standard Finish",
            maxAllowedQuantity,
            unitPrice,
          });
        }

        // 4. Deduplicate accidental identical rapid submissions within deduplication window
        const incomingSignature = buildItemSignature(
          normalizedLines.map((l) => ({
            productId: l.product.id,
            quantity: l.quantity,
            selectedColor: l.selectedColor,
          }))
        );

        if (!options._simulateFailureAfterInsertForTest) {
          const recentCutoff = new Date(Date.now() - DEDUPLICATION_WINDOW_MS);
          const recentMatchingOrders = await tx.orderRequest.findMany({
            where: {
              status: PrismaOrderRequestStatus.REQUEST_SUBMITTED,
              createdAt: { gte: recentCutoff },
              customer: { email: input.customer.email },
            },
            include: ORDER_INCLUDE,
            orderBy: { createdAt: "desc" },
            take: 5,
          });

          for (const candidate of recentMatchingOrders) {
            const candidateSig = buildItemSignature(candidate.items);
            if (candidateSig === incomingSignature) {
              return {
                order: {
                  ...mapPrismaOrderToDomain(candidate),
                  customer: {
                    ...mapPrismaOrderToDomain(candidate).customer,
                    preferredContactMethod: input.customer.preferredContactMethod,
                    instructions: input.customer.instructions,
                  },
                },
                isDuplicate: true,
              };
            }
          }
        }

        // 5. Upsert Customer profile by normalized email
        const customerRecord = await tx.customer.upsert({
          where: { email: input.customer.email },
          update: {
            fullName: input.customer.fullName,
            phone: input.customer.phone,
            company: input.customer.company ?? null,
            deliveryAddress: input.customer.deliveryAddress,
            city: input.customer.city,
            state: input.customer.state,
            pinCode: input.customer.pinCode,
          },
          create: {
            email: input.customer.email,
            fullName: input.customer.fullName,
            phone: input.customer.phone,
            company: input.customer.company ?? null,
            deliveryAddress: input.customer.deliveryAddress,
            city: input.customer.city,
            state: input.customer.state,
            pinCode: input.customer.pinCode,
          },
        });

        // 6. Generate unique human-readable reference ID
        let orderId = generateCandidateOrderId();
        for (let attempt = 0; attempt < 5; attempt++) {
          const collision = await tx.orderRequest.findUnique({
            where: { orderId },
            select: { id: true },
          });
          if (!collision) break;
          orderId = generateCandidateOrderId();
        }

        const totalQuantity = normalizedLines.reduce((sum, l) => sum + l.quantity, 0);
        const estimatedSubtotal = normalizedLines.reduce(
          (sum, l) => sum + l.unitPrice * l.quantity,
          0
        );
        const paymentPolicyNote =
          "No online payment collected at checkout. Our workshop team will review the request, verify filament/materials, and contact you directly to confirm delivery and arrange payment.";

        const skuSummary = normalizedLines
          .map((l) => `${l.product.sku} x${l.quantity} (${l.selectedColor})`)
          .join(", ");

        const historyNoteParts = [
          `Order enquiry submitted via web checkout (Contact via ${input.customer.preferredContactMethod.toUpperCase()}).`,
          `Snapshot SKUs: ${skuSummary}.`,
        ];
        if (input.customer.instructions) {
          historyNoteParts.push(`Customer instructions: ${input.customer.instructions}`);
        }

        // 7. Create OrderRequest + OrderRequestItems + Initial StatusHistory atomically
        const created = await tx.orderRequest.create({
          data: {
            orderId,
            idempotencyKey: idempotencyKey ?? null,
            status: PrismaOrderRequestStatus.REQUEST_SUBMITTED,
            paymentStatus: PrismaPaymentStatus.UNPAID,
            customerId: customerRecord.id,
            recipientName: input.customer.fullName,
            recipientEmail: input.customer.email,
            recipientPhone: input.customer.phone,
            company: input.customer.company ?? null,
            deliveryAddress: input.customer.deliveryAddress,
            city: input.customer.city,
            state: input.customer.state,
            pinCode: input.customer.pinCode,
            preferredContactMethod: input.customer.preferredContactMethod,
            customerInstructions: input.customer.instructions ?? null,
            totalQuantity,
            estimatedSubtotal: new Prisma.Decimal(estimatedSubtotal),
            shippingFee: new Prisma.Decimal(0),
            grandTotal: new Prisma.Decimal(estimatedSubtotal),
            paymentPolicyNote,
            estimatedReviewHours: 24,
            items: {
              create: normalizedLines.map((line) => ({
                productId: line.product.id,
                sku: line.product.sku,
                name: line.product.name,
                category: line.product.category.name,
                image: line.product.images[0]?.url || "/images/hero-workshop.webp",
                unitPrice: new Prisma.Decimal(line.unitPrice),
                priceDisplay: line.product.priceDisplay,
                quantity: line.quantity,
                selectedColor: line.selectedColor,
                material: line.product.material,
                maxAllowedQuantity: line.maxAllowedQuantity,
              })),
            },
            statusHistory: {
              create: {
                status: PrismaOrderRequestStatus.REQUEST_SUBMITTED,
                note: historyNoteParts.join(" "),
                updatedBy: "Customer (Web)",
              },
            },
          },
          include: ORDER_INCLUDE,
        });

        if (options._simulateFailureAfterInsertForTest) {
          throw new RepositoryError(
            "Simulated transaction failure for rollback verification.",
            "QUERY_FAILED"
          );
        }

        const mapped = mapPrismaOrderToDomain(created);
        mapped.customer.preferredContactMethod = input.customer.preferredContactMethod;
        mapped.customer.instructions = input.customer.instructions;

        return { order: mapped, isDuplicate: false };
      });

      // Cache idempotency key strictly after commit succeeds
      if (idempotencyKey && !result.isDuplicate) {
        cache.set(idempotencyKey, {
          orderId: result.order.orderId,
          expiresAt: Date.now() + DEDUPLICATION_WINDOW_MS,
        });
      }

      return result;
    } catch (error) {
      throwSanitizedRepositoryError(error, "createOrderRequest");
    }
  }

  /** Minimal public tracking data; caller must verify customer email before returning it. */
  async getOrderForPublicTracking(ref: string): Promise<PublicOrderTrackingRecord | null> {
    const client = this.getClient();
    const formattedRef = ref.trim().toUpperCase();
    if (!formattedRef) return null;

    try {
      const found = await client.orderRequest.findUnique({
        where: { orderId: formattedRef },
        select: {
          orderId: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          estimatedReviewHours: true,
          customer: { select: { email: true } },
          tracking: {
            select: {
              courierName: true,
              trackingNumber: true,
              dispatchDate: true,
              estimatedDeliveryDate: true,
            },
          },
        },
      });

      if (!found) return null;

      return {
        orderId: found.orderId,
        customerEmail: found.customer.email,
        status: normalizeOrderStatus(found.status),
        createdAt: found.createdAt.getTime(),
        updatedAt: found.updatedAt.getTime(),
        estimatedReviewHours: found.estimatedReviewHours,
        tracking: found.tracking
          ? {
              courierName: mapPrismaCourierName(found.tracking.courierName) ?? null,
              trackingNumber: found.tracking.trackingNumber,
              dispatchDate: found.tracking.dispatchDate?.getTime() ?? null,
              estimatedDeliveryDate: found.tracking.estimatedDeliveryDate?.getTime() ?? null,
            }
          : null,
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "getOrderForPublicTracking");
    }
  }

  /**
   * Lists orders for the Admin Portal with search, status/payment filtering, sorting, pagination,
   * and confirmed-only revenue summary (strictly excluding unpaid orders).
   */
  async listOrders(
    options: AdminOrderListOptions = {}
  ): Promise<AdminOrderListResult> {
    const client = this.getClient();
    const { page, pageSize, skip, take } = normalizePagination(
      options.page,
      options.pageSize,
      25,
      100
    );

    const andConditions: Prisma.OrderRequestWhereInput[] = [];
    if (options.q && options.q.trim()) {
      const q = options.q.trim();
      andConditions.push({
        OR: [
          { orderId: { contains: q, mode: "insensitive" } },
          { recipientName: { contains: q, mode: "insensitive" } },
          { recipientEmail: { contains: q, mode: "insensitive" } },
          { recipientPhone: { contains: q, mode: "insensitive" } },
          { customer: { fullName: { contains: q, mode: "insensitive" } } },
          { customer: { email: { contains: q, mode: "insensitive" } } },
          { customer: { phone: { contains: q, mode: "insensitive" } } },
        ],
      });
    }

    if (options.status && options.status !== "All") {
      const prismaStatus = mapDomainOrderStatusToPrisma(options.status);
      if (!prismaStatus) {
        throw new RepositoryError(
          `Invalid order status filter "${options.status}".`,
          "VALIDATION_ERROR"
        );
      }
      andConditions.push({ status: prismaStatus });
    }

    if (options.paymentStatus && options.paymentStatus !== "All") {
      const prismaPayment = mapDomainPaymentStatusToPrisma(options.paymentStatus);
      if (!prismaPayment) {
        throw new RepositoryError(
          `Invalid payment status filter "${options.paymentStatus}".`,
          "VALIDATION_ERROR"
        );
      }
      andConditions.push({ paymentStatus: prismaPayment });
    }

    const where: Prisma.OrderRequestWhereInput =
      andConditions.length > 0 ? { AND: andConditions } : {};

    let orderBy: Prisma.OrderRequestOrderByWithRelationInput[];
    switch (options.sort) {
      case "oldest":
        orderBy = [{ createdAt: "asc" }, { id: "asc" }];
        break;
      case "amount-high":
        orderBy = [{ grandTotal: "desc" }, { createdAt: "desc" }];
        break;
      case "amount-low":
        orderBy = [{ grandTotal: "asc" }, { createdAt: "desc" }];
        break;
      case "newest":
      default:
        orderBy = [{ createdAt: "desc" }, { id: "desc" }];
        break;
    }

    try {
      const [
        rows,
        total,
        totalCount,
        pendingReviewCount,
        inProductionCount,
        confirmedAgg,
      ] = await Promise.all([
        client.orderRequest.findMany({
          where,
          include: ORDER_INCLUDE,
          orderBy,
          skip,
          take,
        }),
        client.orderRequest.count({ where }),
        client.orderRequest.count(),
        client.orderRequest.count({
          where: {
            status: {
              in: [
                PrismaOrderRequestStatus.REQUEST_SUBMITTED,
                PrismaOrderRequestStatus.UNDER_REVIEW,
              ],
            },
          },
        }),
        client.orderRequest.count({
          where: {
            status: {
              in: [
                PrismaOrderRequestStatus.PROCESSING_IN_PRODUCTION,
                PrismaOrderRequestStatus.QUALITY_CHECK,
              ],
            },
          },
        }),
        client.orderRequest.aggregate({
          where: {
            paymentStatus: PrismaPaymentStatus.PAYMENT_CONFIRMED,
          },
          _sum: {
            grandTotal: true,
          },
        }),
      ]);

      return {
        orders: rows.map(mapPrismaOrderToDomain),
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        summary: {
          totalCount,
          pendingReviewCount,
          inProductionCount,
          confirmedRevenue: decimalToNumber(confirmedAgg._sum.grandTotal, 0),
        },
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "listOrders");
    }
  }

  async getOrderByOrderId(orderId: string): Promise<OrderRequest | null> {
    const client = this.getClient();
    const normalized = orderId.trim().toUpperCase();
    if (!normalized) return null;

    try {
      const row = await client.orderRequest.findUnique({
        where: { orderId: normalized },
        include: ORDER_INCLUDE,
      });
      return row ? mapPrismaOrderToDomain(row) : null;
    } catch (error) {
      throwSanitizedRepositoryError(error, "getOrderByOrderId");
    }
  }

  async updateOrderStatus(params: {
    orderId: string;
    status: OrderRequestStatus | string;
    note?: string;
    updatedBy: string;
    actorAdminId: string;
  }): Promise<OrderRequest | null> {
    const client = this.getClient();
    const normalized = params.orderId.trim().toUpperCase();
    const prismaStatus = mapDomainOrderStatusToPrisma(params.status);
    if (!prismaStatus) {
      throw new RepositoryError(
        `Invalid order status "${params.status}".`,
        "VALIDATION_ERROR"
      );
    }

    try {
      return await client.$transaction(async (tx) => {
        const existing = await tx.orderRequest.findUnique({
          where: { orderId: normalized },
          select: { id: true, status: true, paymentStatus: true },
        });
        if (!existing) return null;

        if (!canTransitionOrderStatus(existing.status, prismaStatus)) {
          throw new RepositoryError("This order status transition is not allowed.", "CONFLICT");
        }
        if (prismaStatus === PrismaOrderRequestStatus.PAYMENT_CONFIRMED && existing.paymentStatus !== PrismaPaymentStatus.PAYMENT_CONFIRMED) {
          throw new RepositoryError("Record and confirm payment before advancing the order to payment confirmed.", "CONFLICT");
        }

        const updated = await tx.orderRequest.update({
          where: { id: existing.id },
          data: {
            status: prismaStatus,
            statusHistory: {
              create: {
                status: prismaStatus,
                note: params.note?.trim() || null,
                updatedBy: params.updatedBy,
              },
            },
          },
          include: ORDER_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            adminId: params.actorAdminId,
            action: "ORDER_STATUS_CHANGED",
            entityType: "OrderRequest",
            entityId: normalized,
            metadata: { previousStatus: existing.status, newStatus: prismaStatus, note: params.note?.trim() || null },
          },
        });

        return mapPrismaOrderToDomain(updated);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      throwSanitizedRepositoryError(error, "updateOrderStatus");
    }
  }

  async updatePaymentStatus(params: {
    orderId: string;
    paymentStatus: PaymentStatus | string;
    note?: string;
    method?: string;
    transactionRef?: string;
    amount?: number;
    updatedBy: string;
    actorAdminId: string;
    idempotencyKey?: string;
  }): Promise<OrderRequest | null> {
    const client = this.getClient();
    const normalized = params.orderId.trim().toUpperCase();
    const prismaPayment = mapDomainPaymentStatusToPrisma(params.paymentStatus);
    if (!prismaPayment) {
      throw new RepositoryError(
        `Invalid payment status "${params.paymentStatus}".`,
        "VALIDATION_ERROR"
      );
    }
    if (!isManualPaymentMethod(params.method)) {
      throw new RepositoryError("Only supported manual payment methods can be recorded.", "VALIDATION_ERROR");
    }

    try {
      return await client.$transaction(async (tx) => {
        const existing = await tx.orderRequest.findUnique({
          where: { orderId: normalized },
          select: { id: true, status: true, paymentStatus: true, grandTotal: true, payments: { select: { idempotencyKey: true, amount: true, method: true, transactionRef: true, status: true } } },
        });
        if (!existing) return null;

        const priorByKey = params.idempotencyKey
          ? existing.payments.find((payment) => payment.idempotencyKey === params.idempotencyKey)
          : undefined;
        if (priorByKey) {
          const sameRequest = params.amount !== undefined && sameIdempotentPaymentRequest(priorByKey, {
            status: prismaPayment,
            amount: params.amount,
            method: params.method,
            transactionRef: params.transactionRef,
          });
          if (!sameRequest) throw new RepositoryError("Idempotency key was already used for a different payment.", "CONFLICT");
          const current = await tx.orderRequest.findUnique({ where: { id: existing.id }, include: ORDER_INCLUDE });
          return current ? mapPrismaOrderToDomain(current) : null;
        }

        const recordsPayment = prismaPayment === PrismaPaymentStatus.PARTIALLY_PAID || prismaPayment === PrismaPaymentStatus.PAYMENT_CONFIRMED || prismaPayment === PrismaPaymentStatus.REFUNDED;
        if (recordsPayment && (!params.idempotencyKey || !params.amount || !Number.isFinite(params.amount) || Math.abs(params.amount * 100 - Math.round(params.amount * 100)) > 1e-8)) {
          throw new RepositoryError("A positive INR amount and idempotency key are required for payment entries.", "VALIDATION_ERROR");
        }
        if (!recordsPayment && (params.amount !== undefined || params.idempotencyKey || params.transactionRef)) {
          throw new RepositoryError("Amounts and payment references are only valid when recording a payment.", "VALIDATION_ERROR");
        }

        const totalCents = Math.round(Number(existing.grandTotal) * 100);
        const settledCents = existing.payments.reduce((sum, payment) => {
          const cents = Math.round(Number(payment.amount) * 100);
          if (payment.status === PrismaPaymentStatus.PAYMENT_CONFIRMED || payment.status === PrismaPaymentStatus.PARTIALLY_PAID) return sum + cents;
          if (payment.status === PrismaPaymentStatus.REFUNDED) return sum - cents;
          return sum;
        }, 0);
        const amountCents = params.amount === undefined ? 0 : Math.round(params.amount * 100);
        validatePaymentLedgerChange({ currentStatus: existing.paymentStatus, nextStatus: prismaPayment, totalCents, settledCents, amountCents });

        const updated = await tx.orderRequest.update({
          where: { id: existing.id },
          data: {
            paymentStatus: prismaPayment,
            ...(recordsPayment
              ? {
                  payments: {
                    create: {
                      amount: new Prisma.Decimal(params.amount!),
                      method: params.method?.trim() || "Manual / UPI",
                      transactionRef: params.transactionRef?.trim() || null,
                      idempotencyKey: params.idempotencyKey,
                      status: prismaPayment,
                      paidAt:
                        prismaPayment === PrismaPaymentStatus.PAYMENT_CONFIRMED ||
                        prismaPayment === PrismaPaymentStatus.PARTIALLY_PAID
                          ? new Date()
                          : null,
                    },
                  },
                }
              : {}),
            ...(params.note?.trim()
              ? {
                  statusHistory: {
                    create: {
                      status: existing.status,
                      note: `Payment status set to ${mapPrismaPaymentStatusToDomain(prismaPayment)}: ${params.note.trim()}`,
                      updatedBy: params.updatedBy,
                    },
                  },
                }
              : {}),
          },
          include: ORDER_INCLUDE,
        });

        await tx.auditLog.create({
          data: {
            adminId: params.actorAdminId,
            action: "ORDER_PAYMENT_UPDATED",
            entityType: "OrderRequest",
            entityId: normalized,
            metadata: { previousPaymentStatus: existing.paymentStatus, newPaymentStatus: prismaPayment, method: params.method?.trim() || null, transactionRef: params.transactionRef?.trim() || null, amount: recordsPayment ? params.amount : null },
          },
        });

        return mapPrismaOrderToDomain(updated);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      throwSanitizedRepositoryError(error, "updatePaymentStatus");
    }
  }

  async addInternalNote(params: {
    orderId: string;
    content: string;
    authorId: string;
  }): Promise<OrderRequest | null> {
    const client = this.getClient();
    const normalized = params.orderId.trim().toUpperCase();
    const content = params.content.trim();
    if (!content) {
      throw new RepositoryError(
        "Internal note content cannot be empty.",
        "VALIDATION_ERROR"
      );
    }

    try {
      return await client.$transaction(async (tx) => {
        const existing = await tx.orderRequest.findUnique({
          where: { orderId: normalized },
          select: { id: true },
        });
        if (!existing) return null;

        await tx.orderInternalNote.create({
          data: {
            orderRequestId: existing.id,
            authorId: params.authorId,
            content,
          },
        });

        const updated = await tx.orderRequest.findUnique({
          where: { id: existing.id },
          include: ORDER_INCLUDE,
        });
        return updated ? mapPrismaOrderToDomain(updated) : null;
      });
    } catch (error) {
      throwSanitizedRepositoryError(error, "addInternalNote");
    }
  }
}

export const prismaOrderRepository = new PrismaOrderRepository();
