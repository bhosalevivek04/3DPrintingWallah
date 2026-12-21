import {
  PRINTER_STATUS_LABELS,
  type PrinterInput,
  type PrinterStatus,
} from "@/types/workshop-printer";

export const PRINTER_FIELD_LIMITS = { name: 80, model: 120, currentJob: 160, notes: 500 };

export class PrinterValidationError extends Error {}

type TextField = keyof typeof PRINTER_FIELD_LIMITS;

function field(value: unknown, label: TextField, required: true): string;
function field(value: unknown, label: TextField): string | null;
function field(value: unknown, label: TextField, required = false): string | null {
  if (!required && value == null) return null;
  if (typeof value !== "string") throw new PrinterValidationError(`Invalid ${label}.`);
  const result = value.trim();
  if (result.length > PRINTER_FIELD_LIMITS[label]) {
    throw new PrinterValidationError(`${label} must be at most ${PRINTER_FIELD_LIMITS[label]} characters.`);
  }
  if (required && !result) throw new PrinterValidationError(`${label} is required.`);
  return result || null;
}

export function parsePrinterInput(raw: unknown): PrinterInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PrinterValidationError("Expected a printer record.");
  }
  const input = raw as Record<string, unknown>;
  const name = field(input.name, "name", true);
  const model = field(input.model, "model", true);
  if (typeof input.status !== "string" || !Object.hasOwn(PRINTER_STATUS_LABELS, input.status)) {
    throw new PrinterValidationError("Select a valid printer status.");
  }
  const status = input.status as PrinterStatus;
  const currentJob = field(input.currentJob, "currentJob");
  const notes = field(input.notes, "notes");
  const availableAt = input.availableAt ?? null;
  if (availableAt !== null) {
    if (typeof availableAt !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(availableAt) ||
        Number.isNaN(Date.parse(availableAt)) ||
        new Date(availableAt).toISOString() !== availableAt) {
      throw new PrinterValidationError("Enter a valid estimated availability date and time.");
    }
  }

  if (status === "PRINTING" && (!currentJob || !availableAt)) {
    throw new PrinterValidationError("Printing requires a current job and an ETA.");
  }
  if (status !== "PRINTING" && currentJob) {
    throw new PrinterValidationError("Only a printer marked Printing can have a current job.");
  }
  if ((status === "AVAILABLE" || status === "OFFLINE") && availableAt) {
    throw new PrinterValidationError("An ETA applies only to printing or maintenance.");
  }
  if (status === "MAINTENANCE" && !notes) {
    throw new PrinterValidationError("Add a note explaining the maintenance.");
  }
  return { name, model, status, currentJob, availableAt, notes };
}

export function parsePrinterVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value >= 2_147_483_647) {
    throw new PrinterValidationError("Invalid printer version. Reload and try again.");
  }
  return value;
}
