import {
  Prisma,
  PrismaClient,
  CustomPrintStatus as PrismaCustomPrintStatus,
  ModelStorageStatus as PrismaModelStorageStatus,
} from "@prisma/client";
import { generatePublicTrackingReference } from "@/lib/tracking/public-tracking";
import { getPrismaClient } from "@/lib/db/prisma";
import type {
  CustomPrintRequest,
  CustomPrintStatus,
  PrintTechnology,
  PrintingColor,
  SurfaceFinish,
} from "@/types/custom-print";
import type { ValidatedCustomPrintInput } from "@/lib/validations/custom-print-schema";
import {
  RepositoryError,
  assertServerContext,
  throwSanitizedRepositoryError,
} from "./mappers";

const CUSTOM_PRINT_INCLUDE = {
  customer: true,
  modelFiles: {
    orderBy: [{ createdAt: "asc" as const }],
  },
  requirements: true,
} satisfies Prisma.CustomPrintRequestInclude;

type PrismaCustomPrintWithRelations = Prisma.CustomPrintRequestGetPayload<{
  include: typeof CUSTOM_PRINT_INCLUDE;
}>;

const DEDUPLICATION_WINDOW_MS = 120 * 1000;

const globalCustomPrintCache = globalThis as unknown as {
  __customPrintIdempotencyCache?: Map<string, { referenceId: string; expiresAt: number }>;
};

if (!globalCustomPrintCache.__customPrintIdempotencyCache) {
  globalCustomPrintCache.__customPrintIdempotencyCache = new Map();
}

export interface CreateCustomPrintResult {
  request: CustomPrintRequest;
  isDuplicate: boolean;
}

export interface CreateCustomPrintOptions {
  idempotencyKey?: string;
  _simulateFailureAfterInsertForTest?: boolean;
}

export interface PublicCustomPrintTrackingRecord {
  referenceId: string;
  customerEmail: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  estimatedQuotationHours: number;
}

function mapPrismaStatusToDomain(status: PrismaCustomPrintStatus): CustomPrintStatus {
  switch (status) {
    case PrismaCustomPrintStatus.SUBMITTED:
      return "submitted";
    case PrismaCustomPrintStatus.UNDER_CAD_REVIEW:
      return "under_review";
    case PrismaCustomPrintStatus.SLICED_PENDING_QUOTE:
      return "quotation_prepared";
    case PrismaCustomPrintStatus.QUOTED:
      return "quotation_sent";
    case PrismaCustomPrintStatus.ACCEPTED:
      return "accepted";
    case PrismaCustomPrintStatus.IN_PRODUCTION:
      return "in_production";
    case PrismaCustomPrintStatus.COMPLETED:
      return "completed";
    case PrismaCustomPrintStatus.REJECTED:
      return "rejected";
  }
}

function generateReferenceId(): string {
  return generatePublicTrackingReference("NWL-REQ");
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 Bytes";
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

function serializeDimensions(
  dims: ValidatedCustomPrintInput["requirements"]["dimensions"]
): string {
  if (dims.useOriginal) {
    return `Original (${dims.unit})`;
  }
  return `${dims.width ?? "-"} × ${dims.height ?? "-"} × ${dims.depth ?? "-"} ${dims.unit}`;
}

function mapRowToDomain(
  row: PrismaCustomPrintWithRelations,
  originalInput?: ValidatedCustomPrintInput
): CustomPrintRequest {
  const primaryFile = row.modelFiles[0];
  const req = row.requirements;
  const sizeBytes = primaryFile ? Number(primaryFile.sizeBytes) : 0;
  const isLocalPlaceholder =
    !primaryFile?.r2Key || primaryFile.r2Key.startsWith("pending-local-cache/");

  return {
    id: row.referenceId,
    referenceId: row.referenceId,
    status: mapPrismaStatusToDomain(row.status),
    modelFile: {
      id: originalInput?.modelFile.id || primaryFile?.id || row.id,
      name: primaryFile?.fileName || originalInput?.modelFile.name || "model.stl",
      size: sizeBytes,
      formattedSize: originalInput?.modelFile.formattedSize || formatBytes(sizeBytes),
      extension: primaryFile?.extension || ".stl",
      mimeType: primaryFile?.contentType || "application/octet-stream",
      // Never report a placeholder key as an uploaded R2 storageKey
      ...(isLocalPlaceholder || !primaryFile?.r2Key ? {} : { storageKey: primaryFile.r2Key }),
      uploadedAt: primaryFile ? primaryFile.createdAt.getTime() : row.createdAt.getTime(),
    },
    ...(originalInput?.referenceImages ? { referenceImages: originalInput.referenceImages } : {}),
    requirements: originalInput?.requirements ?? {
      technology: (req?.infillDensity?.startsWith("tech:")
        ? (req.infillDensity.replace("tech:", "") as PrintTechnology)
        : "recommend"),
      material: req?.material || "Standard Workshop Recommendation",
      color: (req?.color || "Grey") as PrintingColor,
      surfaceFinish: (req?.finish || "Standard Finish") as SurfaceFinish,
      quantity: req?.quantity || 1,
      dimensions: { useOriginal: true, unit: "mm" },
      additionalNotes: req?.specialInstructions ?? undefined,
    },
    customer: {
      fullName: row.customer.fullName,
      email: row.customer.email,
      phone: row.customer.phone,
      company: row.customer.company ?? undefined,
      city: row.customer.city ?? undefined,
      pincode: row.customer.pinCode ?? undefined,
      additionalNotes: originalInput?.customer.additionalNotes,
      consentGiven: true,
    },
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    estimatedQuotationHours: row.estimatedQuotationHours,
  };
}

/**
 * Server-only Prisma repository for custom 3D printing requests on Neon PostgreSQL.
 */
export class PrismaCustomPrintRepository {
  private getClient(): PrismaClient {
    assertServerContext();
    const client = getPrismaClient();
    if (!client) {
      throw new RepositoryError(
        "Database connection is not configured for PrismaCustomPrintRepository.",
        "DATABASE_UNAVAILABLE"
      );
    }
    return client;
  }

  async createRequest(
    input: ValidatedCustomPrintInput,
    options: CreateCustomPrintOptions = {}
  ): Promise<CreateCustomPrintResult> {
    const client = this.getClient();
    const cache = globalCustomPrintCache.__customPrintIdempotencyCache!;
    const nowMs = Date.now();

    for (const [k, entry] of cache.entries()) {
      if (entry.expiresAt <= nowMs) cache.delete(k);
    }

    const idempotencyKey = options.idempotencyKey;

    try {
      // 1. Check DB idempotencyKey first, then same-isolate cache
      if (idempotencyKey && !options._simulateFailureAfterInsertForTest) {
        const existingByDbKey = await client.customPrintRequest.findUnique({
          where: { idempotencyKey },
          include: CUSTOM_PRINT_INCLUDE,
        });
        if (existingByDbKey) {
          return {
            request: mapRowToDomain(existingByDbKey, input),
            isDuplicate: true,
          };
        }

        const cached = cache.get(idempotencyKey);
        if (cached && cached.expiresAt > nowMs) {
          const existing = await client.customPrintRequest.findUnique({
            where: { referenceId: cached.referenceId },
            include: CUSTOM_PRINT_INCLUDE,
          });
          if (existing) {
            return {
              request: mapRowToDomain(existing, input),
              isDuplicate: true,
            };
          }
        }
      }

      const result = await client.$transaction(async (tx) => {
        // 2. Database duplicate protection within short window (matching email + filename + size + material + qty)
        if (!options._simulateFailureAfterInsertForTest) {
          const recentCutoff = new Date(Date.now() - DEDUPLICATION_WINDOW_MS);
          const recentCandidates = await tx.customPrintRequest.findMany({
            where: {
              status: PrismaCustomPrintStatus.SUBMITTED,
              createdAt: { gte: recentCutoff },
              customer: { email: input.customer.email },
            },
            include: CUSTOM_PRINT_INCLUDE,
            orderBy: { createdAt: "desc" },
            take: 5,
          });

          for (const candidate of recentCandidates) {
            const cFile = candidate.modelFiles[0];
            const cReq = candidate.requirements;
            if (
              cFile &&
              cReq &&
              cFile.fileName === input.modelFile.name &&
              Number(cFile.sizeBytes) === input.modelFile.size &&
              cReq.quantity === input.requirements.quantity &&
              cReq.material === input.requirements.material
            ) {
              return {
                request: mapRowToDomain(candidate, input),
                isDuplicate: true,
              };
            }
          }
        }

        // 3. Upsert customer record by normalized email (preserve existing deliveryAddress/state)
        const customerRecord = await tx.customer.upsert({
          where: { email: input.customer.email },
          update: {
            fullName: input.customer.fullName,
            phone: input.customer.phone,
            ...(input.customer.company ? { company: input.customer.company } : {}),
            ...(input.customer.city ? { city: input.customer.city } : {}),
            ...(input.customer.pincode ? { pinCode: input.customer.pincode } : {}),
          },
          create: {
            email: input.customer.email,
            fullName: input.customer.fullName,
            phone: input.customer.phone,
            company: input.customer.company ?? null,
            city: input.customer.city ?? null,
            pinCode: input.customer.pincode ?? null,
          },
        });

        // 4. Generate unique NWL-REQ-YYYYMMDD-XXXX reference ID
        let referenceId = generateReferenceId();
        for (let attempt = 0; attempt < 5; attempt++) {
          const collision = await tx.customPrintRequest.findUnique({
            where: { referenceId },
            select: { id: true },
          });
          if (!collision) break;
          referenceId = generateReferenceId();
        }

        const colorValue = input.requirements.customColorDetails
          ? `${input.requirements.color} (${input.requirements.customColorDetails})`
          : input.requirements.color;

        const finishValue = input.requirements.customFinishDetails
          ? `${input.requirements.surfaceFinish} (${input.requirements.customFinishDetails})`
          : input.requirements.surfaceFinish;

        const dimensionSummary = serializeDimensions(input.requirements.dimensions);

        const noteLines: string[] = [];
        if (input.requirements.additionalNotes) {
          noteLines.push(`Print notes: ${input.requirements.additionalNotes}`);
        }
        if (input.customer.additionalNotes) {
          noteLines.push(`Customer notes: ${input.customer.additionalNotes}`);
        }
        if (input.referenceImages && input.referenceImages.length > 0) {
          noteLines.push(
            `Reference images (${input.referenceImages.length}): ${input.referenceImages
              .map((i) => `${i.name} (${i.formattedSize})`)
              .join(", ")}`
          );
        }

        const hasVerifiedR2Key = Boolean(input.modelFile.storageKey);
        const storedStorageKey =
          input.modelFile.storageKey ||
          `pending-local-cache/${referenceId}/${input.modelFile.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

        const created = await tx.customPrintRequest.create({
          data: {
            referenceId,
            idempotencyKey: idempotencyKey ?? null,
            status: PrismaCustomPrintStatus.SUBMITTED,
            customerId: customerRecord.id,
            estimatedQuotationHours: 24,
            modelFiles: {
              create: {
                fileName: input.modelFile.name,
                extension: input.modelFile.extension,
                sizeBytes: BigInt(input.modelFile.size),
                r2Key: storedStorageKey,
                storageStatus: hasVerifiedR2Key
                  ? PrismaModelStorageStatus.UPLOADED_TO_R2
                  : PrismaModelStorageStatus.LOCAL_CACHE_ONLY,
                contentType: input.modelFile.mimeType,
                sha256Hash: input.modelFile.sha256Hash ?? null,
                estimatedDimensions: dimensionSummary,
              },
            },
            requirements: {
              create: {
                quantity: input.requirements.quantity,
                material: input.requirements.material,
                color: colorValue,
                finish: finishValue,
                infillDensity: `tech:${input.requirements.technology}`,
                specialInstructions: noteLines.length > 0 ? noteLines.join("\n") : null,
              },
            },
          },
          include: CUSTOM_PRINT_INCLUDE,
        });

        if (options._simulateFailureAfterInsertForTest) {
          throw new Error("Simulated transaction failure for custom print rollback test.");
        }

        return {
          request: mapRowToDomain(created, input),
          isDuplicate: false,
        };
      });

      if (idempotencyKey && !result.isDuplicate) {
        cache.set(idempotencyKey, {
          referenceId: result.request.referenceId,
          expiresAt: Date.now() + DEDUPLICATION_WINDOW_MS,
        });
      }

      return result;
    } catch (error) {
      throwSanitizedRepositoryError(error, "createCustomPrintRequest");
    }
  }

  /** Minimal public tracking data; caller must verify customer email before returning it. */
  async getRequestForPublicTracking(ref: string): Promise<PublicCustomPrintTrackingRecord | null> {
    const client = this.getClient();
    const formattedRef = ref.trim().toUpperCase();
    if (!formattedRef) return null;

    try {
      const found = await client.customPrintRequest.findUnique({
        where: { referenceId: formattedRef },
        select: {
          referenceId: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          estimatedQuotationHours: true,
          customer: { select: { email: true } },
        },
      });

      if (!found) return null;

      return {
        referenceId: found.referenceId,
        customerEmail: found.customer.email,
        status: mapPrismaStatusToDomain(found.status),
        createdAt: found.createdAt.getTime(),
        updatedAt: found.updatedAt.getTime(),
        estimatedQuotationHours: found.estimatedQuotationHours,
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "getRequestForPublicTracking");
    }
  }

  /**
   * Retrieves private ModelFile metadata + customer email for authorized download checks.
   */
  async getModelFileForAuthorizedDownload(referenceId: string): Promise<{
    referenceId: string;
    customerEmail: string;
    fileName: string;
    r2Key: string | null;
    storageStatus: PrismaModelStorageStatus;
    contentType: string;
    sizeBytes: number;
  } | null> {
    const client = this.getClient();
    const formattedRef = referenceId.trim().toUpperCase();
    if (!formattedRef) return null;

    try {
      const found = await client.customPrintRequest.findUnique({
        where: { referenceId: formattedRef },
        select: {
          referenceId: true,
          customer: { select: { email: true } },
          modelFiles: {
            select: {
              fileName: true,
              r2Key: true,
              storageStatus: true,
              contentType: true,
              sizeBytes: true,
            },
            orderBy: [{ createdAt: "asc" }],
            take: 1,
          },
        },
      });

      const primary = found?.modelFiles[0];
      if (!found || !primary) return null;

      return {
        referenceId: found.referenceId,
        customerEmail: found.customer.email,
        fileName: primary.fileName,
        r2Key: primary.r2Key,
        storageStatus: primary.storageStatus,
        contentType: primary.contentType,
        sizeBytes: Number(primary.sizeBytes),
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "getModelFileForAuthorizedDownload");
    }
  }

  async getUploadCompletionOwner(idempotencyKey: string): Promise<{
    customerEmail: string;
    r2Key: string | null;
  } | null> {
    const client = this.getClient();
    try {
      const row = await client.customPrintRequest.findUnique({
        where: { idempotencyKey },
        select: {
          customer: { select: { email: true } },
          modelFiles: { select: { r2Key: true }, orderBy: { createdAt: "asc" }, take: 1 },
        },
      });
      return row ? { customerEmail: row.customer.email, r2Key: row.modelFiles[0]?.r2Key ?? null } : null;
    } catch (error) {
      throwSanitizedRepositoryError(error, "getUploadCompletionOwner");
    }
  }
}

export const prismaCustomPrintRepository = new PrismaCustomPrintRepository();
