"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { parsePrinterInput, PRINTER_FIELD_LIMITS } from "@/lib/validations/workshop-printer-schema";
import { PRINTER_STATUS_LABELS, type PrinterInput, type PrinterStatus, type WorkshopPrinter } from "@/types/workshop-printer";

const inputClass = "mt-1 block w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600";

function toDateTimeLocal(utc: string | null | undefined) {
  if (!utc) return "";
  const date = new Date(utc);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function PrinterEditor({
  printer,
  onCancel,
  onSave,
}: {
  printer?: WorkshopPrinter;
  onCancel: () => void;
  onSave: (data: PrinterInput, printer?: WorkshopPrinter) => Promise<void>;
}) {
  const [status, setStatus] = useState<PrinterStatus>(printer?.status ?? "AVAILABLE");
  const [jobDraft, setJobDraft] = useState(printer?.currentJob ?? "");
  const [etaDrafts, setEtaDrafts] = useState(() => ({
    PRINTING: printer?.status === "PRINTING" ? toDateTimeLocal(printer.availableAt) : "",
    MAINTENANCE: printer?.status === "MAINTENANCE" ? toDateTimeLocal(printer.availableAt) : "",
  }));
  const firstInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    firstInput.current?.focus();
  }, []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const etaStatus = status === "PRINTING" || status === "MAINTENANCE" ? status : null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError("");
    const form = new FormData(event.currentTarget);
    const local = etaStatus === null ? "" : etaDrafts[etaStatus];
    try {
      let eta: string | null = null;
      if (local) {
        const date = new Date(local);
        if (Number.isNaN(date.getTime()) || toDateTimeLocal(date.toISOString()) !== local) {
          throw new Error("Choose a valid time in your local time zone.");
        }
        // Preserve existing precision when editing unrelated fields.
        eta = printer?.status === status && printer.availableAt && local === toDateTimeLocal(printer.availableAt) ? printer.availableAt : date.toISOString();
      }
      const data = parsePrinterInput({
        name: form.get("name"),
        model: form.get("model"),
        status,
        currentJob: status === "PRINTING" ? jobDraft : null,
        availableAt: eta,
        notes: form.get("notes"),
      });
      setSaving(true);
      await onSave(data, printer);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the printer.");
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="printer-editor-title" className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6">
      <h2 id="printer-editor-title" className="mb-4 text-base font-bold">{printer ? `Edit ${printer.name}` : "Add a printer"}</h2>
      <form onSubmit={submit}>
        <fieldset disabled={saving} className="grid gap-4 text-sm sm:grid-cols-2">
          <label>Printer name
            <input ref={firstInput} name="name" className={inputClass} maxLength={PRINTER_FIELD_LIMITS.name} defaultValue={printer?.name} required />
          </label>
          <label>Make / model
            <input name="model" className={inputClass} maxLength={PRINTER_FIELD_LIMITS.model} defaultValue={printer?.model} required />
          </label>
          <label>Status
            <select className={inputClass} value={status} onChange={(event) => setStatus(event.target.value as PrinterStatus)}>
              {Object.entries(PRINTER_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {status === "PRINTING" && (
            <label>Current job
              <input name="job" className={inputClass} maxLength={PRINTER_FIELD_LIMITS.currentJob} required
                value={jobDraft} onChange={(event) => setJobDraft(event.target.value)} placeholder="Job name or internal reference" />
            </label>
          )}
          {etaStatus && (
            <label>Estimated available at ({status === "PRINTING" ? "required" : "optional"})
              <input name="eta" type="datetime-local" step={60} className={inputClass} required={status === "PRINTING"}
                value={etaDrafts[etaStatus]} onChange={(event) => {
                  const value = event.target.value;
                  setEtaDrafts((previous) => ({ ...previous, [etaStatus]: value }));
                }} aria-describedby="printer-eta-zone" />
              <span id="printer-eta-zone" className="mt-1 block text-xs text-stone-600">Your browser’s local time zone.</span>
            </label>
          )}
          <label className="sm:col-span-2">{status === "MAINTENANCE" ? "Maintenance reason (required)" : "Internal notes (optional)"}
            <textarea name="notes" className={inputClass} maxLength={PRINTER_FIELD_LIMITS.notes}
              defaultValue={printer?.notes ?? ""} required={status === "MAINTENANCE"} rows={3} />
          </label>
          <div className="flex flex-wrap gap-3 sm:col-span-2">
            <button type="submit" className="rounded-lg bg-[var(--primary)] px-4 py-2 font-semibold text-white disabled:opacity-60">
              {saving ? "Saving…" : "Save printer"}
            </button>
            <button type="button" onClick={onCancel} className="rounded-lg border border-stone-300 px-4 py-2 font-semibold">Cancel</button>
          </div>
        </fieldset>
        {error && <p role="alert" className="mt-3 text-sm text-red-800">{error}</p>}
      </form>
    </section>
  );
}
