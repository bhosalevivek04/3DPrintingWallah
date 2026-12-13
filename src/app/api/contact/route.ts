import { NextRequest, NextResponse } from "next/server";
import { validateContactEnquiry } from "@/lib/validations/contact-schema";
import { enquiryService } from "@/services/enquiry-service";
import {
  RepositoryError,
  prismaEnquiryRepository,
  shouldUseMockData,
} from "@/lib/repositories";
import {
  EmailDispatchResult,
  sendContactEnquiryEmails,
} from "@/lib/email/order-email-service";

// Maximum allowable request body size (50 KB)
const MAX_BODY_BYTES = 50 * 1024;
const IDEMPOTENCY_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/;

export async function POST(req: NextRequest) {
  try {
    // 1. Check content length
    const contentLength = req.headers.get("content-length");
    if (contentLength && parseInt(contentLength, 10) > MAX_BODY_BYTES) {
      return NextResponse.json(
        {
          success: false,
          error: "Payload too large. Maximum size is 50 KB.",
        },
        { status: 413 }
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid JSON payload.",
        },
        { status: 400 }
      );
    }

    // 2. Validate and sanitize inputs
    const validation = validateContactEnquiry(rawBody);
    if (!validation.success || !validation.data) {
      return NextResponse.json(
        {
          success: false,
          error: "Validation failed.",
          fieldErrors: validation.errors,
        },
        { status: 400 }
      );
    }

    const headerKey = req.headers.get("x-idempotency-key")?.trim();
    if (headerKey && !IDEMPOTENCY_PATTERN.test(headerKey)) {
      return NextResponse.json(
        {
          success: false,
          error: "Validation failed: Invalid idempotency key format.",
        },
        { status: 400 }
      );
    }

    const validatedInput = validation.data;

    // 3. Persist enquiry (Neon PostgreSQL by default when DATABASE_URL is configured)
    const useMock = shouldUseMockData();
    let enquiry;
    let isDuplicate = false;

    if (!useMock) {
      const created = await prismaEnquiryRepository.createEnquiry(validatedInput, {
        idempotencyKey: headerKey || undefined,
      });
      enquiry = created.enquiry;
      isDuplicate = created.isDuplicate;
    } else {
      enquiry = await enquiryService.createEnquiry({
        customerName: validatedInput.name,
        email: validatedInput.email,
        phone: validatedInput.phone,
        subject: validatedInput.subject,
        message: validatedInput.message,
      });
    }

    // 4. Send Notification Email ONLY after successful persistence (never fake delivery)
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
        emailResult = await sendContactEnquiryEmails(enquiry);
      } catch (emailErr) {
        console.warn(
          "[API /api/contact] Email notification failed after persistence:",
          emailErr instanceof Error ? emailErr.message : "Unknown error"
        );
        emailResult = {
          sentToCustomer: false,
          sentToTeam: false,
          provider: "unconfigured",
          status: "failed",
          notes: "Email dispatch failed; enquiry remains safely recorded.",
        };
      }
    }

    return NextResponse.json(
      {
        success: true,
        enquiryId: enquiry.id,
        persistence: useMock ? "mock_workshop_inbox" : "neon_postgresql",
        emailDelivered: emailResult.sentToCustomer && emailResult.sentToTeam,
        emailStatusNote: emailResult.notes,
        message: isDuplicate
          ? "Your enquiry was already logged. Returning your existing reference ID."
          : "Your message has been received and logged in the workshop queue.",
      },
      { status: isDuplicate ? 200 : 201 }
    );
  } catch (err) {
    if (err instanceof RepositoryError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "DATABASE_UNAVAILABLE"
          ? 503
          : 500;
      return NextResponse.json(
        {
          success: false,
          error: err.message,
        },
        { status }
      );
    }

    console.error(
      "[API /api/contact] Internal error:",
      err instanceof Error ? err.message : "Unknown error"
    );
    return NextResponse.json(
      {
        success: false,
        error: "An unexpected server error occurred while processing your message.",
      },
      { status: 500 }
    );
  }
}
