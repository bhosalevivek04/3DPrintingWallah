import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession, type RequireAdminOptions } from "@/lib/auth/admin-guard";
import { RepositoryError } from "@/lib/repositories/mappers";
import { workshopPrinterRepository, type WorkshopPrinterStore } from "@/lib/repositories/workshop-printer-repository";
import { parsePrinterInput, parsePrinterVersion, PrinterValidationError } from "@/lib/validations/workshop-printer-schema";

interface PrinterHandlerDeps {
  printers?: WorkshopPrinterStore;
  authOptions?: Pick<RequireAdminOptions, "secretOverride" | "authStoreOverride">;
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function failure(error: unknown) {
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
    const raw: unknown = await req.json().catch(() => {
      throw new PrinterValidationError("Invalid JSON request body.");
    });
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
