import { NextRequest, NextResponse } from "next/server";
import { productService } from "@/services/product-service";
import { OrderRequest, OrderRequestResponse } from "@/types/order";
import { CartItem } from "@/types/cart";
import {
  sendOrderRequestEmails,
  EmailDispatchResult,
} from "@/lib/email/order-email-service";
import { validateOrderRequestPayload } from "@/lib/validations/order-schema";
import { generatePublicTrackingReference } from "@/lib/tracking/public-tracking";
import {
  RepositoryError,
  prismaOrderRepository,
  shouldUseMockData,
} from "@/lib/repositories";

// In-memory fallback repository strictly for offline prototype / USE_MOCK_DATA="true" mode
const globalOrders = global as unknown as {
  __orderRequestsStore?: Map<string, OrderRequest>;
};

if (!globalOrders.__orderRequestsStore) {
  globalOrders.__orderRequestsStore = new Map<string, OrderRequest>();
}

export const ordersStore = globalOrders.__orderRequestsStore;

function generateMockOrderId(): string {
  return generatePublicTrackingReference("NWL-ORD");
}

export async function POST(req: NextRequest) {
  try {
    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json<OrderRequestResponse>(
        {
          success: false,
          message: "Validation failed: Invalid JSON request body.",
          error: "Invalid JSON",
        },
        { status: 400 }
      );
    }

    const headerKey = req.headers.get("x-idempotency-key");
    const validation = validateOrderRequestPayload(rawBody, headerKey);

    if (!validation.success || !validation.data) {
      return NextResponse.json<OrderRequestResponse>(
        {
          success: false,
          message: validation.firstError || "Validation failed.",
          error: validation.firstError || "Invalid order request payload",
        },
        { status: 400 }
      );
    }

    const validatedInput = validation.data;

    // 1. Live Neon PostgreSQL Path (Transactional Persistence)
    if (!shouldUseMockData()) {
      const { order, isDuplicate } = await prismaOrderRepository.createOrderRequest(
        validatedInput,
        { idempotencyKey: validatedInput.idempotencyKey }
      );

      // Dispatch email notifications ONLY after the transaction commits (and skip on duplicate replay)
      let emailResult: EmailDispatchResult = {
        sentToCustomer: false,
        sentToTeam: false,
        provider: "unconfigured",
        status: "unconfigured",
        notes: isDuplicate
          ? "Duplicate submission replay; confirmation email was not re-sent."
          : "Email service not invoked.",
      };

      if (!isDuplicate) {
        try {
          emailResult = await sendOrderRequestEmails(order);
        } catch (emailErr) {
          console.warn(
            "[API /api/order-requests] Email notification failed after DB commit:",
            emailErr instanceof Error ? emailErr.message : "Unknown error"
          );
          emailResult = {
            sentToCustomer: false,
            sentToTeam: false,
            provider: "unconfigured",
            status: "failed",
            notes: "Email dispatch failed; order request remains safely stored.",
          };
        }
      }

      return NextResponse.json<OrderRequestResponse>(
        {
          success: true,
          orderId: order.orderId,
          order,
          emailResult,
          message: isDuplicate
            ? "Your order request was already received. Returning your existing Reference ID."
            : "Your order request has been received! Our workshop team will contact you shortly.",
        },
        { status: isDuplicate ? 200 : 201 }
      );
    }

    // 2. Explicit Mock Fallback Path (Only when USE_MOCK_DATA="true" or DATABASE_URL absent)
    const verifiedItems: CartItem[] = [];
    let calculatedSubtotal = 0;
    let totalQuantity = 0;

    for (const rawItem of validatedInput.items) {
      const canonicalProduct =
        (await productService.getProductById(rawItem.productId)) ??
        (await productService.getProductBySlug(rawItem.productId));

      if (!canonicalProduct) {
        return NextResponse.json<OrderRequestResponse>(
          {
            success: false,
            message: `Validation failed: Product with ID "${rawItem.productId}" was not found.`,
            error: "Product not found",
          },
          { status: 400 }
        );
      }

      if (canonicalProduct.isQuoteBased || canonicalProduct.price === null) {
        return NextResponse.json<OrderRequestResponse>(
          {
            success: false,
            message: `Product "${canonicalProduct.name}" requires a bespoke quotation and cannot be ordered directly via checkout. Please submit a custom 3D printing request.`,
            error: "Quote-based product cannot be ordered directly",
          },
          { status: 400 }
        );
      }

      if (
        canonicalProduct.availability === "out_of_stock" &&
        !canonicalProduct.allowBackorders
      ) {
        return NextResponse.json<OrderRequestResponse>(
          {
            success: false,
            message: `Product "${canonicalProduct.name}" is currently out of stock.`,
            error: "Out of stock",
          },
          { status: 400 }
        );
      }

      const maxAllowed =
        canonicalProduct.availability === "made_to_order" ||
        !canonicalProduct.trackInventory
          ? 10
          : Math.min(canonicalProduct.stockQuantity ?? 10, 10);

      if (rawItem.quantity > maxAllowed) {
        return NextResponse.json<OrderRequestResponse>(
          {
            success: false,
            message: `Validation failed: Requested quantity (${rawItem.quantity}) for "${canonicalProduct.name}" exceeds available limit (${maxAllowed}).`,
            error: "Quantity exceeds available stock",
          },
          { status: 400 }
        );
      }

      const unitPrice = canonicalProduct.price;
      calculatedSubtotal += unitPrice * rawItem.quantity;
      totalQuantity += rawItem.quantity;

      verifiedItems.push({
        productId: canonicalProduct.id,
        slug: canonicalProduct.slug,
        name: canonicalProduct.name,
        category: canonicalProduct.category,
        image: canonicalProduct.images[0] || "/images/hero-workshop.webp",
        unitPrice,
        priceDisplay: canonicalProduct.priceDisplay,
        quantity: rawItem.quantity,
        availability: canonicalProduct.availability,
        maxAllowedQuantity: maxAllowed,
        selectedColor:
          rawItem.selectedColor || canonicalProduct.colors?.[0] || "Standard Finish",
        material: canonicalProduct.material,
      });
    }

    let orderId = generateMockOrderId();
    while (ordersStore.has(orderId)) {
      orderId = generateMockOrderId();
    }

    const timestamp = Date.now();
    const newOrder: OrderRequest = {
      orderId,
      status: "Request Submitted",
      paymentStatus: "Unpaid",
      customer: validatedInput.customer,
      items: verifiedItems,
      totalQuantity,
      estimatedSubtotal: calculatedSubtotal,
      shippingFee: 0,
      grandTotal: calculatedSubtotal,
      paymentPolicyNote:
        "No online payment collected at checkout. Our workshop team will review the request, verify filament/materials, and contact you directly to confirm delivery and arrange payment.",
      createdAt: timestamp,
      updatedAt: timestamp,
      estimatedReviewHours: 24,
    };

    ordersStore.set(orderId, newOrder);

    let emailResult: EmailDispatchResult = {
      sentToCustomer: false,
      sentToTeam: false,
      provider: "unconfigured",
      status: "unconfigured",
      notes: "Email service not invoked.",
    };
    try {
      emailResult = await sendOrderRequestEmails(newOrder);
    } catch (emailErr) {
      console.warn(
        "Email service notice:",
        emailErr instanceof Error ? emailErr.message : "Unknown error"
      );
    }

    return NextResponse.json<OrderRequestResponse>(
      {
        success: true,
        orderId,
        order: newOrder,
        emailResult,
        message:
          "Your order request has been received! Our workshop team will contact you shortly.",
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof RepositoryError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "CONFLICT"
          ? 409
          : err.code === "DATABASE_UNAVAILABLE"
          ? 503
          : 500;
      return NextResponse.json<OrderRequestResponse>(
        {
          success: false,
          message: err.message,
          error: err.code,
        },
        { status }
      );
    }

    console.error(
      "[API /api/order-requests] Unexpected error:",
      err instanceof Error ? err.message : "Unknown error"
    );
    return NextResponse.json<OrderRequestResponse>(
      {
        success: false,
        message:
          "An unexpected server error occurred while processing your order request. Please try again.",
        error: "Internal server error",
      },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json(
    { success: false, error: "Unable to verify tracking details." },
    { status: 404, headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}
