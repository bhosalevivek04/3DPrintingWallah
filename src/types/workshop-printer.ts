export const PRINTER_STATUS_LABELS = {
  AVAILABLE: "Available",
  PRINTING: "Printing",
  MAINTENANCE: "Maintenance",
  OFFLINE: "Offline",
} as const;

export type PrinterStatus = keyof typeof PRINTER_STATUS_LABELS;

export interface PrinterInput {
  name: string;
  model: string;
  status: PrinterStatus;
  currentJob: string | null;
  availableAt: string | null;
  notes: string | null;
}

export interface WorkshopPrinter extends PrinterInput {
  id: string;
  version: number;
  updatedAt: string;
}
