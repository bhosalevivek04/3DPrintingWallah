import {
  PrismaClient,
  ContactEnquiryStatus as PrismaContactEnquiryStatus,
} from "@prisma/client";
import { getPrismaClient } from "@/lib/db/prisma";
import type { ContactEnquiry, EnquiryStatus } from "@/types/admin";
import type { ContactEnquiryInput } from "@/lib/validations/contact-schema";
import {
  RepositoryError,
  assertServerContext,
  throwSanitizedRepositoryError,
} from "./mappers";

const DEDUPLICATION_WINDOW_MS = 120 * 1000;

const globalEnquiryCache = globalThis as unknown as {
  __enquiryIdempotencyCache?: Map<string, { enquiryId: string; expiresAt: number }>;
};

if (!globalEnquiryCache.__enquiryIdempotencyCache) {
  globalEnquiryCache.__enquiryIdempotencyCache = new Map();
}

export interface CreateEnquiryResult {
  enquiry: ContactEnquiry;
  isDuplicate: boolean;
}

export interface CreateEnquiryOptions {
  idempotencyKey?: string;
}

function mapPrismaStatusToDomain(status: PrismaContactEnquiryStatus): EnquiryStatus {
  switch (status) {
    case PrismaContactEnquiryStatus.NEW:
      return "New";
    case PrismaContactEnquiryStatus.IN_PROGRESS:
      return "In Progress";
    case PrismaContactEnquiryStatus.RESOLVED:
      return "Resolved";
  }
}

function generateEnquiryId(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const randomSuffix = Math.floor(1000 + Math.random() * 9000);
  return `NWL-ENQ-${year}${month}${day}-${randomSuffix}`;
}

function mapRowToDomain(row: {
  id: string;
  customerName: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string;
  status: PrismaContactEnquiryStatus;
  internalReplyNote: string | null;
  submittedAt: Date;
  resolvedAt: Date | null;
}): ContactEnquiry {
  return {
    id: row.id,
    customerName: row.customerName,
    email: row.email,
    phone: row.phone ?? "",
    subject: row.subject,
    message: row.message,
    status: mapPrismaStatusToDomain(row.status),
    submittedAt: row.submittedAt.getTime(),
    internalReplyNote: row.internalReplyNote ?? undefined,
    resolvedAt: row.resolvedAt?.getTime(),
  };
}

/**
 * Server-only Prisma repository for customer contact enquiries on Neon PostgreSQL.
 */
export class PrismaEnquiryRepository {
  constructor(private readonly clientProvider: () => PrismaClient | null = getPrismaClient) {}

  private getClient(): PrismaClient {
    assertServerContext();
    const client = this.clientProvider();
    if (!client) {
      throw new RepositoryError(
        "Database connection is not configured for PrismaEnquiryRepository.",
        "DATABASE_UNAVAILABLE"
      );
    }
    return client;
  }

  async createEnquiry(
    input: ContactEnquiryInput,
    options: CreateEnquiryOptions = {}
  ): Promise<CreateEnquiryResult> {
    const client = this.getClient();
    const cache = globalEnquiryCache.__enquiryIdempotencyCache!;
    const nowMs = Date.now();

    for (const [k, entry] of cache.entries()) {
      if (entry.expiresAt <= nowMs) cache.delete(k);
    }

    const idempotencyKey = options.idempotencyKey;

    try {
      // Persisted keys provide retry safety across isolates and deployments.
      if (idempotencyKey) {
        const persisted = await client.contactEnquiry.findUnique({ where: { idempotencyKey } });
        if (persisted) return { enquiry: mapRowToDomain(persisted), isDuplicate: true };
        const cached = cache.get(idempotencyKey);
        if (cached && cached.expiresAt > nowMs) {
          const existing = await client.contactEnquiry.findUnique({
            where: { id: cached.enquiryId },
          });
          if (existing) {
            return { enquiry: mapRowToDomain(existing), isDuplicate: true };
          }
        }
      }

      // 2. Duplicate protection within 120s window (identical email + subject + message)
      const recentCutoff = new Date(Date.now() - DEDUPLICATION_WINDOW_MS);
      const recentDuplicate = await client.contactEnquiry.findFirst({
        where: {
          email: input.email,
          subject: input.subject,
          message: input.message,
          submittedAt: { gte: recentCutoff },
        },
        orderBy: { submittedAt: "desc" },
      });

      if (recentDuplicate) {
        return { enquiry: mapRowToDomain(recentDuplicate), isDuplicate: true };
      }

      // 3. Generate unique human-readable enquiry ID (NWL-ENQ-YYYYMMDD-XXXX)
      let enquiryId = generateEnquiryId();
      for (let attempt = 0; attempt < 5; attempt++) {
        const collision = await client.contactEnquiry.findUnique({
          where: { id: enquiryId },
          select: { id: true },
        });
        if (!collision) break;
        enquiryId = generateEnquiryId();
      }

      const created = await client.contactEnquiry.create({
        data: {
          id: enquiryId,
          customerName: input.name,
          email: input.email,
          phone: input.phone ?? null,
          subject: input.subject,
          message: input.message,
          status: PrismaContactEnquiryStatus.NEW,
          idempotencyKey: idempotencyKey ?? null,
        },
      });

      if (idempotencyKey) {
        cache.set(idempotencyKey, {
          enquiryId: created.id,
          expiresAt: Date.now() + DEDUPLICATION_WINDOW_MS,
        });
      }

      return { enquiry: mapRowToDomain(created), isDuplicate: false };
    } catch (error) {
      if (idempotencyKey && (error as { code?: string })?.code === "P2002") {
        const winner = await client.contactEnquiry.findUnique({ where: { idempotencyKey } });
        if (winner) return { enquiry: mapRowToDomain(winner), isDuplicate: true };
      }
      throwSanitizedRepositoryError(error, "createEnquiry");
    }
  }

  async getEnquiryById(id: string): Promise<ContactEnquiry | null> {
    const client = this.getClient();
    const trimmed = id.trim();
    if (!trimmed) return null;

    try {
      const found = await client.contactEnquiry.findUnique({
        where: { id: trimmed },
      });
      return found ? mapRowToDomain(found) : null;
    } catch (error) {
      throwSanitizedRepositoryError(error, "getEnquiryById");
    }
  }
}

export const prismaEnquiryRepository = new PrismaEnquiryRepository();
