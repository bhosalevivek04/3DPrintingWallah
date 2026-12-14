import { Prisma, type WorkshopPrinter as PrinterRow } from "@prisma/client";
import { getPrismaClient } from "@/lib/db/prisma";
import { assertServerContext, RepositoryError } from "@/lib/repositories/mappers";
import type { PrinterInput, WorkshopPrinter } from "@/types/workshop-printer";

export interface WorkshopPrinterStore {
  list(): Promise<WorkshopPrinter[]>;
  create(input: PrinterInput, adminId: string): Promise<WorkshopPrinter>;
  update(id: string, input: PrinterInput, version: number, adminId: string): Promise<WorkshopPrinter>;
}

function requireDatabase() {
  assertServerContext();
  const client = getPrismaClient();
  if (!client) throw new RepositoryError("Printer storage is unavailable.", "DATABASE_UNAVAILABLE");
  return client;
}

function serialize({ id, name, model, status, currentJob, availableAt, notes, version, updatedAt }: PrinterRow): WorkshopPrinter {
  return { id, name, model, status, currentJob, availableAt: availableAt?.toISOString() ?? null, notes, version, updatedAt: updatedAt.toISOString() };
}

function toData(input: PrinterInput) {
  return { ...input, availableAt: input.availableAt ? new Date(input.availableAt) : null };
}

function fail(error: unknown): never {
  if (error instanceof RepositoryError) throw error;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") throw new RepositoryError("A printer with that name already exists.", "CONFLICT");
    if (error.code === "P2025") {
      throw new RepositoryError("This printer was changed or removed. Close the editor and refresh the list.", "CONFLICT");
    }
  }
  console.error("[Workshop printers] Database operation failed.");
  throw new RepositoryError("Printer storage is unavailable. Please try again.", "DATABASE_UNAVAILABLE");
}

async function audit(tx: Prisma.TransactionClient, adminId: string, row: PrinterRow, action: "PRINTER_CREATED" | "PRINTER_UPDATED") {
  await tx.auditLog.create({
    data: {
      adminId,
      action,
      entityType: "WorkshopPrinter",
      entityId: row.id,
      // Record operational state, not free-text job and maintenance details.
      metadata: { status: row.status, availableAt: row.availableAt?.toISOString() ?? null, version: row.version },
    },
  });
}

export const workshopPrinterRepository: WorkshopPrinterStore = {
  async list() {
    try {
      const rows = await requireDatabase().workshopPrinter.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }] });
      return rows.map(serialize);
    } catch (error) {
      fail(error);
    }
  },
  async create(input, adminId) {
    try {
      return await requireDatabase().$transaction(async (tx) => {
        const row = await tx.workshopPrinter.create({ data: toData(input) });
        await audit(tx, adminId, row, "PRINTER_CREATED");
        return serialize(row);
      });
    } catch (error) {
      fail(error);
    }
  },
  async update(id, input, version, adminId) {
    try {
      return await requireDatabase().$transaction(async (tx) => {
        const exists = await tx.workshopPrinter.findUnique({ where: { id }, select: { id: true } });
        if (!exists) throw new RepositoryError("Printer not found.", "NOT_FOUND");
        const row = await tx.workshopPrinter.update({
          where: { id, version },
          data: { ...toData(input), version: { increment: 1 } },
        });
        await audit(tx, adminId, row, "PRINTER_UPDATED");
        return serialize(row);
      });
    } catch (error) {
      fail(error);
    }
  },
};
