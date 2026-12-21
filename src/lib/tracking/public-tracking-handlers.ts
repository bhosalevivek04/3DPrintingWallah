import { NextResponse } from "next/server";
import {
  checkPublicTrackingRateLimit,
  extractTrackingClientIp,
  trackingEmailMatches,
} from "./public-tracking";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" };
const GENERIC_FAILURE = { success: false, error: "Unable to verify tracking details." };

export interface PublicOrderTrackingRecord {
  orderId: string;
  customerEmail: string;
  status: string;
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

export interface PublicCustomPrintTrackingRecord {
  referenceId: string;
  customerEmail: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  estimatedQuotationHours: number;
}

interface TrackingRequest {
  reference: string;
  email: string;
}

function trackingRequestInvalid(body: unknown): TrackingRequest | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const values = body as Record<string, unknown>;
  if (typeof values.reference !== "string" || typeof values.email !== "string") return null;
  const reference = values.reference.trim().toUpperCase();
  const email = values.email.trim();
  if (!reference || reference.length > 80 || email.length > 254 || !/^\S+@\S+\.\S+$/.test(email)) return null;
  return { reference, email };
}

function rateLimitedResponse(retryAfterSeconds: number) {
  return NextResponse.json(
    { success: false, error: "Too many tracking attempts. Please try again later." },
    {
      status: 429,
      headers: { ...NO_STORE, "Retry-After": String(retryAfterSeconds) },
    }
  );
}

function verificationFailed(status = 404) {
  return NextResponse.json(GENERIC_FAILURE, { status, headers: NO_STORE });
}

async function readRequest(req: Request): Promise<TrackingRequest | null> {
  try {
    return trackingRequestInvalid(await req.json());
  } catch {
    return null;
  }
}

export async function handlePublicOrderTracking(
  req: Request,
  deps: { findOrder: (reference: string) => Promise<PublicOrderTrackingRecord | null> }
) {
  const limit = checkPublicTrackingRateLimit(extractTrackingClientIp(req.headers));
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
  const input = await readRequest(req);
  if (!input) return verificationFailed(400);

  try {
    const order = await deps.findOrder(input.reference);
    const verified = trackingEmailMatches(input.email, order?.customerEmail);
    if (!order || !verified) return verificationFailed();

    return NextResponse.json(
      {
        success: true,
        order: {
          reference: order.orderId,
          status: order.status,
          createdAt: order.createdAt,
          updatedAt: order.updatedAt,
          estimatedReviewHours: order.estimatedReviewHours,
          shipment: order.tracking
            ? {
                courierName: order.tracking.courierName,
                trackingNumber: order.tracking.trackingNumber,
                dispatchDate: order.tracking.dispatchDate,
                estimatedDeliveryDate: order.tracking.estimatedDeliveryDate,
              }
            : null,
        },
      },
      { status: 200, headers: NO_STORE }
    );
  } catch {
    return verificationFailed(503);
  }
}

export async function handlePublicCustomPrintTracking(
  req: Request,
  deps: { findRequest: (reference: string) => Promise<PublicCustomPrintTrackingRecord | null> }
) {
  const limit = checkPublicTrackingRateLimit(extractTrackingClientIp(req.headers));
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
  const input = await readRequest(req);
  if (!input) return verificationFailed(400);

  try {
    const request = await deps.findRequest(input.reference);
    const verified = trackingEmailMatches(input.email, request?.customerEmail);
    if (!request || !verified) return verificationFailed();

    return NextResponse.json(
      {
        success: true,
        request: {
          reference: request.referenceId,
          status: request.status,
          createdAt: request.createdAt,
          updatedAt: request.updatedAt,
          estimatedQuotationHours: request.estimatedQuotationHours,
        },
      },
      { status: 200, headers: NO_STORE }
    );
  } catch {
    return verificationFailed(503);
  }
}
