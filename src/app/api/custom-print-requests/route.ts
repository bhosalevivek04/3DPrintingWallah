import { NextRequest, NextResponse } from "next/server";
import { CustomPrintRequest, SubmissionResponse } from "@/types/custom-print";
import {
  MAX_MODEL_FILE_SIZE_BYTES,
  objectStorageAdapter,
  type SupportedModelExtension,
} from "@/services/storage-adapter";
import {
  validateCustomPrintPayload,
  validateModelFileMagicBytes,
} from "@/lib/validations/custom-print-schema";
import { verifyUploadAuthorization } from "@/lib/storage/r2-authorizations";
import { generatePublicTrackingReference } from "@/lib/tracking/public-tracking";
import {
  RepositoryError,
  prismaCustomPrintRepository,
  shouldUseMockData,
} from "@/lib/repositories";
import {
  EmailDispatchResult,
  sendCustomPrintEmails,
} from "@/lib/email/order-email-service";

// In-memory fallback repository strictly for offline prototype / USE_MOCK_DATA="true" mode
const globalCustomPrints = globalThis as unknown as {
  __customPrintRequestsStore?: Map<string, CustomPrintRequest>;
};

if (!globalCustomPrints.__customPrintRequestsStore) {
  globalCustomPrints.__customPrintRequestsStore = new Map<string, CustomPrintRequest>();
}

export const requestsStore = globalCustomPrints.__customPrintRequestsStore;

function generateMockReferenceId(): string {
  return generatePublicTrackingReference("NWL-REQ");
}

export async function POST(req: NextRequest) {
  try {
    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json<SubmissionResponse>(
        {
          success: false,
          message: "Validation failed: Invalid JSON request body.",
          error: "Invalid JSON",
        },
        { status: 400 }
      );
    }

    const headerKey = req.headers.get("x-idempotency-key");
    const isR2Configured = objectStorageAdapter.isConfigured();

    const validation = validateCustomPrintPayload(rawBody, {
      headerIdempotencyKey: headerKey,
      isR2Configured,
    });

    if (!validation.success || !validation.data) {
      return NextResponse.json<SubmissionResponse>(
        {
          success: false,
          message: validation.firstError || "Validation failed.",
          error: validation.firstError || "Invalid custom print request payload",
        },
        { status: 400 }
      );
    }

    const validatedInput = validation.data;
    const hasVerifiedStorageKey = Boolean(validatedInput.modelFile.storageKey);

    // A local IndexedDB file is only a draft; production requests require the private R2 copy.
    if (process.env.NODE_ENV === "production" && !isR2Configured) {
      return NextResponse.json(
        {
          success: false,
          message: "Private model uploads are temporarily unavailable. Please try again later.",
          error: "STORAGE_UNAVAILABLE",
        },
        { status: 503 }
      );
    }

    if (isR2Configured && !hasVerifiedStorageKey) {
      return NextResponse.json({ success: false, message: "A verified private model upload is required.", error: "UPLOAD_AUTHORIZATION_REQUIRED" }, { status: 401 });
    }

    if (hasVerifiedStorageKey) {
      const token = req.headers.get("x-upload-authorization") || "";
      const grant = await verifyUploadAuthorization(token);
      const model = validatedInput.modelFile;
      if (
        !grant || !model.storageKey || grant.key !== model.storageKey ||
        grant.email !== validatedInput.customer.email.toLowerCase() ||
        grant.idempotencyKey !== validatedInput.idempotencyKey ||
        grant.fileName !== model.name || grant.fileSize !== model.size ||
        model.extension.toLowerCase() !== grant.fileName.slice(grant.fileName.lastIndexOf(".")).toLowerCase()
      ) {
        return NextResponse.json({ success: false, message: "Upload authorization is invalid, expired, or does not match this request.", error: "UPLOAD_AUTHORIZATION_INVALID" }, { status: 403 });
      }
      if (!shouldUseMockData() && validatedInput.idempotencyKey) {
        const existing = await prismaCustomPrintRepository.getUploadCompletionOwner(validatedInput.idempotencyKey);
        if (existing && (
          existing.customerEmail.toLowerCase() !== grant.email ||
          existing.r2Key !== grant.key
        )) {
          return NextResponse.json({ success: false, message: "This upload authorization cannot complete a different or previously submitted request.", error: "UPLOAD_AUTHORIZATION_REPLAYED" }, { status: 409 });
        }
      }
    }

    // Verify object actually exists in private R2 bucket before persisting DB record
    if (hasVerifiedStorageKey && validatedInput.modelFile.storageKey) {
      const head = await objectStorageAdapter.headObject(
        validatedInput.modelFile.storageKey
      );
      if (
        !head.exists ||
        head.contentLength !== validatedInput.modelFile.size ||
        (head.contentType && head.contentType.split(";")[0].trim().toLowerCase() !== validatedInput.modelFile.mimeType.toLowerCase()) ||
        (head.contentLength !== undefined &&
          (head.contentLength <= 0 || head.contentLength > MAX_MODEL_FILE_SIZE_BYTES))
      ) {
        return NextResponse.json<SubmissionResponse>(
          {
            success: false,
            message:
              "Uploaded 3D model file could not be verified in cloud storage. Please retry the upload.",
            error: "R2_OBJECT_NOT_FOUND",
          },
          { status: 400 }
        );
      }
      const headerBytes = await objectStorageAdapter.readObjectHeader(validatedInput.modelFile.storageKey);
      const extension = validatedInput.modelFile.extension.toLowerCase();
      if (!headerBytes || !validateModelFileMagicBytes(extension as SupportedModelExtension, headerBytes)) {
        return NextResponse.json({ success: false, message: "Uploaded model content does not match its declared file type.", error: "R2_CONTENT_INVALID" }, { status: 400 });
      }
    }

    const storageMode = hasVerifiedStorageKey
      ? "cloudflare_r2"
      : "local_indexeddb_only";

    // 1. Live Neon PostgreSQL Path
    if (!shouldUseMockData()) {
      const { request, isDuplicate } =
        await prismaCustomPrintRepository.createRequest(validatedInput, {
          idempotencyKey: validatedInput.idempotencyKey,
        });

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
          emailResult = await sendCustomPrintEmails(request);
        } catch (emailErr) {
          console.warn(
            "[API /api/custom-print-requests] Email notification failed after DB commit:",
            emailErr instanceof Error ? emailErr.message : "Unknown error"
          );
          emailResult = {
            sentToCustomer: false,
            sentToTeam: false,
            provider: "unconfigured",
            status: "failed",
            notes: "Email dispatch failed; custom print request remains safely saved.",
          };
        }
      }

      return NextResponse.json<
        SubmissionResponse & {
          emailResult?: EmailDispatchResult;
          storageMode?: string;
        }
      >(
        {
          success: true,
          referenceId: request.referenceId,
          message: isDuplicate
            ? "Your custom printing request was already received. Returning your existing Reference ID."
            : "Your custom printing request has been submitted successfully!",
          request,
          emailResult,
          storageMode,
        },
        { status: isDuplicate ? 200 : 201 }
      );
    }

    // 2. Explicit Mock Fallback Path
    let referenceId = generateMockReferenceId();
    while (requestsStore.has(referenceId)) {
      referenceId = generateMockReferenceId();
    }

    const timestamp = Date.now();
    const newRequest: CustomPrintRequest = {
      id: referenceId,
      referenceId,
      status: "submitted",
      modelFile: validatedInput.modelFile,
      referenceImages: validatedInput.referenceImages,
      requirements: validatedInput.requirements,
      customer: validatedInput.customer,
      createdAt: timestamp,
      updatedAt: timestamp,
      estimatedQuotationHours: 24,
    };

    requestsStore.set(referenceId, newRequest);

    let emailResult: EmailDispatchResult = {
      sentToCustomer: false,
      sentToTeam: false,
      provider: "unconfigured",
      status: "unconfigured",
      notes: "Email service not invoked.",
    };
    try {
      emailResult = await sendCustomPrintEmails(newRequest);
    } catch {
      emailResult = {
        sentToCustomer: false,
        sentToTeam: false,
        provider: "unconfigured",
        status: "failed",
        notes: "Email dispatch failed.",
      };
    }

    return NextResponse.json<
      SubmissionResponse & { emailResult?: EmailDispatchResult; storageMode?: string }
    >(
      {
        success: true,
        referenceId,
        message: "Your custom printing request has been submitted successfully!",
        request: newRequest,
        emailResult,
        storageMode,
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
      return NextResponse.json<SubmissionResponse>(
        {
          success: false,
          message: err.message,
          error: err.code,
        },
        { status }
      );
    }

    console.error(
      "[API /api/custom-print-requests] Unexpected error:",
      err instanceof Error ? err.message : "Unknown error"
    );
    return NextResponse.json<SubmissionResponse>(
      {
        success: false,
        message:
          "An unexpected server error occurred while processing your request. Please try again.",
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
