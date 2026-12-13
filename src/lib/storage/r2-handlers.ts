import { NextRequest, NextResponse } from "next/server";
import {
  requireAdminApiSession,
  type RequireAdminOptions,
} from "@/lib/auth/admin-guard";
import { validateCsrfRequest } from "@/lib/auth/csrf";
import { prismaCustomPrintRepository } from "@/lib/repositories/custom-print-repository";
import { validateUploadUrlRequestPayload } from "@/lib/validations/custom-print-schema";
import {
  isValidPrivateModelKey,
  objectStorageAdapter,
  type IObjectStorageAdapter,
} from "@/services/storage-adapter";
import { ModelStorageStatus as PrismaModelStorageStatus } from "@prisma/client";
import { issueUploadAuthorization, verifyCustomerDownloadAuthorization } from "@/lib/storage/r2-authorizations";

const REFERENCE_ID_PATTERN = /^[a-zA-Z0-9_-]{6,64}$/;

export interface R2ModelFileLookupResult {
  referenceId: string;
  customerEmail: string;
  fileName: string;
  r2Key: string | null;
  storageStatus: PrismaModelStorageStatus;
  contentType: string;
  sizeBytes: number;
}

export interface R2HandlerDeps {
  storage?: IObjectStorageAdapter;
  lookupModelFile?: (referenceId: string) => Promise<R2ModelFileLookupResult | null>;
  checkUploadRateLimit?: (ip: string) => { allowed: boolean; retryAfterSeconds: number };
  authorizationSecretOverride?: string;
  authOptions?: Pick<RequireAdminOptions, "secretOverride" | "authStoreOverride">;
}

const uploadAttempts = globalThis as typeof globalThis & { __r2UploadAttempts?: Map<string, number[]> };
const UPLOAD_LIMIT = 5;
const UPLOAD_WINDOW_MS = 60 * 60 * 1000;

function checkUploadRateLimit(ip: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
  const attempts = uploadAttempts.__r2UploadAttempts ?? (uploadAttempts.__r2UploadAttempts = new Map<string, number[]>());
  for (const [key, times] of attempts) {
    const recent = times.filter((time: number) => now - time < UPLOAD_WINDOW_MS);
    if (recent.length) attempts.set(key, recent);
    else attempts.delete(key);
  }
  const recent = (attempts.get(ip) ?? []).filter((time: number) => now - time < UPLOAD_WINDOW_MS);
  if (recent.length >= UPLOAD_LIMIT) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((UPLOAD_WINDOW_MS - (now - recent[0])) / 1000)) };
  }
  recent.push(now);
  attempts.set(ip, recent);
  return { allowed: true, retryAfterSeconds: 0 };
}

function noStoreJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
    },
  });
}

export async function handleRequestModelUploadUrl(
  req: NextRequest,
  deps: R2HandlerDeps = {}
): Promise<NextResponse> {
  const csrf = validateCsrfRequest(req);
  if (!csrf.valid || !req.headers.get("origin") && !req.headers.get("referer")) {
    return noStoreJson({ success: false, error: "Same-origin upload authorization is required.", code: "CSRF_FAILED" }, 403);
  }
  const rate = (deps.checkUploadRateLimit ?? checkUploadRateLimit)(req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown");
  if (!rate.allowed) {
    return NextResponse.json({ success: false, error: "Upload authorization rate limit exceeded.", code: "RATE_LIMITED" }, {
      status: 429,
      headers: { "Cache-Control": "no-store", "Retry-After": String(rate.retryAfterSeconds) },
    });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return noStoreJson(
      {
        success: false,
        error: "Invalid JSON payload.",
        code: "VALIDATION_ERROR",
      },
      400
    );
  }

  const validation = validateUploadUrlRequestPayload(rawBody);
  if (!validation.success || !validation.data) {
    return noStoreJson(
      {
        success: false,
        error: validation.firstError || "Invalid model file upload request.",
        errors: validation.errors,
        code: "VALIDATION_ERROR",
      },
      400
    );
  }

  try {
    const storage = deps.storage ?? objectStorageAdapter;
    const result = await storage.getSignedUploadUrl(
      validation.data.fileName,
      validation.data.fileSize,
      validation.data.mimeType
    );

    const uploadAuthorization = result.fileKey && result.isConfigured
      ? await issueUploadAuthorization({
          key: result.fileKey,
          email: validation.data.customerEmail,
          idempotencyKey: validation.data.idempotencyKey,
          fileName: validation.data.fileName,
          fileSize: validation.data.fileSize,
        }, 15 * 60_000, deps.authorizationSecretOverride)
      : undefined;

    return noStoreJson(
      {
        success: true,
        ...result,
        uploadAuthorization,
      },
      200
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to prepare model upload.";
    return noStoreJson(
      {
        success: false,
        error: message,
        code: "UPLOAD_PREPARATION_FAILED",
      },
      400
    );
  }
}

async function resolvePrivateDownloadResponse(
  record: R2ModelFileLookupResult | null,
  storage: IObjectStorageAdapter
): Promise<NextResponse> {
  if (!record) {
    return noStoreJson(
      {
        success: false,
        error: "Custom print request not found.",
        code: "NOT_FOUND",
      },
      404
    );
  }

  if (
    record.storageStatus !== PrismaModelStorageStatus.UPLOADED_TO_R2 ||
    !record.r2Key ||
    !isValidPrivateModelKey(record.r2Key)
  ) {
    return noStoreJson(
      {
        success: false,
        error:
          "This model file is stored only in the customer's local browser cache and has not been uploaded to R2.",
        code: "FILE_NOT_IN_R2",
      },
      404
    );
  }

  if (!storage.isConfigured()) {
    return noStoreJson(
      { success: false, error: "Private model storage is temporarily unavailable.", code: "STORAGE_UNAVAILABLE" },
      503
    );
  }

  let storedObject;
  try {
    storedObject = await storage.headObject(record.r2Key);
  } catch {
    return noStoreJson(
      { success: false, error: "Unable to verify the private model file. Please retry shortly.", code: "STORAGE_UNAVAILABLE" },
      503
    );
  }
  if (!storedObject.exists || storedObject.contentLength !== record.sizeBytes) {
    return noStoreJson(
      { success: false, error: "The private model file is missing or does not match its saved metadata.", code: "FILE_NOT_FOUND" },
      404
    );
  }

  const downloadUrl = await storage.getSignedDownloadUrl(
    record.r2Key,
    record.fileName
  );
  if (!downloadUrl) {
    return noStoreJson(
      {
        success: false,
        error: "Cloudflare R2 storage is not configured to sign download URLs.",
        code: "STORAGE_UNAVAILABLE",
      },
      503
    );
  }

  return noStoreJson(
    {
      success: true,
      referenceId: record.referenceId,
      fileName: record.fileName,
      contentType: record.contentType,
      sizeBytes: record.sizeBytes,
      downloadUrl,
      expiresInSeconds: 120,
    },
    200
  );
}

export async function handleAdminModelFileDownload(
  req: NextRequest,
  referenceId: string,
  deps: R2HandlerDeps = {}
): Promise<NextResponse> {
  const auth = await requireAdminApiSession(req, {
    permissions: ["custom_prints:read"],
    skipCsrf: true,
    ...deps.authOptions,
  });
  if (!auth.ok) return auth.response;

  const formattedRef = referenceId?.trim().toUpperCase() || "";
  if (!REFERENCE_ID_PATTERN.test(formattedRef)) {
    return noStoreJson(
      {
        success: false,
        error: "Invalid custom print reference identifier.",
        code: "VALIDATION_ERROR",
      },
      400
    );
  }

  const lookup =
    deps.lookupModelFile ??
    ((ref: string) =>
      prismaCustomPrintRepository.getModelFileForAuthorizedDownload(ref));
  const record = await lookup(formattedRef);
  const storage = deps.storage ?? objectStorageAdapter;

  return resolvePrivateDownloadResponse(record, storage);
}

export async function handleCustomerModelFileDownload(
  req: NextRequest,
  referenceId: string,
  deps: R2HandlerDeps = {}
): Promise<NextResponse> {
  const formattedRef = referenceId?.trim().toUpperCase() || "";
  if (!REFERENCE_ID_PATTERN.test(formattedRef)) {
    return noStoreJson(
      {
        success: false,
        error: "Invalid custom print reference identifier.",
        code: "VALIDATION_ERROR",
      },
      400
    );
  }

  const { searchParams } = new URL(req.url);
  const token = searchParams.get("access") || "";
  if (!token) {
    return noStoreJson(
      {
        success: false,
        error: "Customer email verification is required to download this model file.",
        code: "UNAUTHORIZED",
      },
      401
    );
  }

  const grant = await verifyCustomerDownloadAuthorization(token, deps.authorizationSecretOverride);
  if (!grant || grant.referenceId !== formattedRef) {
    return noStoreJson({ success: false, error: "Customer download authorization is invalid or expired.", code: "FORBIDDEN" }, 403);
  }

  const lookup =
    deps.lookupModelFile ??
    ((ref: string) =>
      prismaCustomPrintRepository.getModelFileForAuthorizedDownload(ref));
  const record = await lookup(formattedRef);

  if (!record) {
    return noStoreJson(
      {
        success: false,
        error: "Custom print request not found.",
        code: "NOT_FOUND",
      },
      404
    );
  }

  if (record.customerEmail.trim().toLowerCase() !== grant.email) {
    return noStoreJson(
      {
        success: false,
        error: "You are not authorized to access this custom print model file.",
        code: "FORBIDDEN",
      },
      403
    );
  }

  const storage = deps.storage ?? objectStorageAdapter;
  const response = await resolvePrivateDownloadResponse(record, storage);
  if (response.status !== 200 || searchParams.get("download") !== "1") return response;
  const payload = await response.json() as { downloadUrl?: string };
  if (!payload.downloadUrl) return response;
  return NextResponse.redirect(payload.downloadUrl, {
    status: 302,
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
