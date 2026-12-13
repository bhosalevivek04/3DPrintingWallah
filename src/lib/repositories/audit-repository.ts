import { Prisma } from "@prisma/client";
import { getPrismaClient } from "@/lib/db/prisma";
import {
  RepositoryError,
  assertServerContext,
  throwSanitizedRepositoryError,
} from "./mappers";

export type AdminAuditAction =
  | "PRODUCT_CREATED"
  | "PRODUCT_UPDATED"
  | "PRODUCT_DUPLICATED"
  | "PRODUCT_ARCHIVED"
  | "CATEGORY_CREATED"
  | "CATEGORY_UPDATED"
  | "CATEGORY_DELETED"
  | "CATEGORY_REORDERED"
  | "ORDER_STATUS_CHANGED"
  | "ORDER_PAYMENT_UPDATED"
  | "ORDER_NOTE_ADDED"
  | "CUSTOM_PRINT_STATUS_CHANGED"
  | "CUSTOM_PRINT_NOTE_ADDED"
  | "ENQUIRY_STATUS_CHANGED"
  | "ENQUIRY_NOTE_ADDED"
  | "QUOTATION_CREATED"
  | "QUOTATION_UPDATED"
  | "QUOTATION_STATUS_CHANGED"
  | "QUOTATION_EMAIL_ACCEPTED";

// Contact enquiry actions share the existing AuditLog table; no schema change is needed.

export type AuditEntityType = "Product" | "Category" | "OrderRequest" | "CustomPrintRequest" | "ContactEnquiry" | "Quotation";

export interface RecordAdminAuditInput {
  adminId: string;
  action: AdminAuditAction | string;
  entityType: AuditEntityType | string;
  entityId: string;
  metadata?: Record<string, unknown>;
}

export interface AdminAuditStore {
  recordAction(input: RecordAdminAuditInput): Promise<{ id: string }>;
}

export class PrismaAuditRepository implements AdminAuditStore {
  async recordAction(input: RecordAdminAuditInput): Promise<{ id: string }> {
    assertServerContext();
    const client = getPrismaClient();
    if (!client) {
      throw new RepositoryError(
        "Database client is unavailable for audit logging.",
        "DATABASE_UNAVAILABLE"
      );
    }

    try {
      const created = await client.auditLog.create({
        data: {
          adminId: input.adminId,
          action: input.action,
          entityType: input.entityType,
          entityId: input.entityId,
          metadata:
            input.metadata !== undefined
              ? (input.metadata as Prisma.InputJsonValue)
              : undefined,
        },
        select: { id: true },
      });
      return created;
    } catch (error) {
      throwSanitizedRepositoryError(error, "recordAuditAction");
    }
  }

  async listEntityAuditLogs(
    entityType: AuditEntityType | string,
    entityId: string,
    limit = 30
  ) {
    assertServerContext();
    const client = getPrismaClient();
    if (!client) {
      throw new RepositoryError(
        "Database client is unavailable for audit log queries.",
        "DATABASE_UNAVAILABLE"
      );
    }

    try {
      const rows = await client.auditLog.findMany({
        where: { entityType, entityId },
        include: {
          admin: {
            select: { id: true, name: true, role: true },
          },
        },
        orderBy: [{ timestamp: "desc" }],
        take: limit,
      });

      return rows.map((row) => ({
        id: row.id,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        metadata: row.metadata as Record<string, unknown> | null,
        timestamp: row.timestamp.getTime(),
        admin: {
          id: row.admin.id,
          name: row.admin.name,
          role: row.admin.role,
        },
      }));
    } catch (error) {
      throwSanitizedRepositoryError(error, "listEntityAuditLogs");
    }
  }
}

export const prismaAuditRepository = new PrismaAuditRepository();
