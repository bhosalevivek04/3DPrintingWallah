import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession, type RequireAdminOptions } from "@/lib/auth/admin-guard";
import { RepositoryError } from "@/lib/repositories/mappers";
import { workshopPrinterRepository, type WorkshopPrinterStore } from "@/lib/repositories/workshop-printer-repository";
import { parsePrinterInput, parsePrinterVersion, PrinterValidationError } from "@/lib/validations/workshop-printer-schema";

const MAX_PRINTER_BODY_BYTES = 16 * 1024;
class PrinterBodyTooLargeError extends Error {}

async function readPrinterJson(req: NextRequest): Promise<unknown> {
  const length = req.headers.get("content-length");
  if (length !== null && Number(length) > MAX_PRINTER_BODY_BYTES) {
    throw new PrinterBodyTooLargeError();
  }
  const reader = req.body?.getReader();
  if (!reader) throw new PrinterValidationError("Invalid JSON request body.");

  const buffer = new Uint8Array(MAX_PRINTER_BODY_BYTES);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > MAX_PRINTER_BODY_BYTES - size) {
        void reader.cancel().catch(() => {});
        throw new PrinterBodyTooLargeError();
      }
      buffer.set(value, size);
      size += value.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
  } catch (error) {
    if (error instanceof PrinterBodyTooLargeError) throw error;
    throw new PrinterValidationError("Invalid JSON request body.");
  } finally {
    reader.releaseLock();
  }
}

interface PrinterHandlerDeps {
  printers?: WorkshopPrinterStore;
  authOptions?: Pick<RequireAdminOptions, "secretOverride" | "authStoreOverride">;
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function failure(error: unknown) {
  if (error instanceof PrinterBodyTooLargeError) return json({ error: "Printer request body exceeds 16 KiB." }, 413);
  if (error instanceof PrinterValidationError) return json({ error: error.message }, 400);
  if (error instanceof RepositoryError) {
    if (error.code === "NOT_FOUND") return json({ error: error.message }, 404);
    if (error.code === "CONFLICT") return json({ error: error.message }, 409);
    if (error.code === "DATABASE_UNAVAILABLE") return json({ error: error.message }, 503);
  }
  return json({ error: "The printer request could not be completed." }, 500);
}

export async function listAdminPrinters(req: NextRequest, deps: PrinterHandlerDeps = {}) {
  const auth = await requireAdminApiSession(req, { ...deps.authOptions, permissions: ["printers:read"] });
  if (!auth.ok) {
    auth.response.headers.set("Cache-Control", "no-store");
    return auth.response;
  }
  try {
    return json({ printers: await (deps.printers ?? workshopPrinterRepository).list() });
  } catch (error) {
    return failure(error);
  }
}

export async function saveAdminPrinter(req: NextRequest, id: string | undefined, deps: PrinterHandlerDeps = {}) {
  const auth = await requireAdminApiSession(req, { ...deps.authOptions, permissions: ["printers:write"] });
  if (!auth.ok) {
    auth.response.headers.set("Cache-Control", "no-store");
    return auth.response;
  }
  try {
    if (id !== undefined && !/^[a-z0-9]{1,64}$/.test(id)) {
      throw new PrinterValidationError("Invalid printer ID.");
    }
    const raw = await readPrinterJson(req);
    const input = parsePrinterInput(raw);
    const printers = deps.printers ?? workshopPrinterRepository;
    const actor = auth.session.user.id;
    const printer = id === undefined
      ? await printers.create(input, actor)
      : await printers.update(id, input, parsePrinterVersion((raw as Record<string, unknown>).version), actor);
    return json({ printer }, id === undefined ? 201 : 200);
  } catch (error) {
    return failure(error);
  }
}
