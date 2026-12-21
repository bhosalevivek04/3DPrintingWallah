"use client";

import { useEffect, useRef, useState } from "react";
import { Printer, RefreshCw } from "lucide-react";
import { PrinterEditor } from "./printer-editor";
import { PRINTER_STATUS_LABELS, type PrinterInput, type PrinterStatus, type WorkshopPrinter } from "@/types/workshop-printer";

const statusColors: Record<PrinterStatus, string> = {
  AVAILABLE: "bg-emerald-50 text-emerald-800",
  PRINTING: "bg-blue-50 text-blue-800",
  MAINTENANCE: "bg-amber-50 text-amber-900",
  OFFLINE: "bg-stone-100 text-stone-700",
};
const statuses = Object.keys(PRINTER_STATUS_LABELS) as PrinterStatus[];
const control = "rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-semibold hover:bg-stone-50 disabled:opacity-60";

async function printerRequest<T>(suffix = "", options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/admin/printers${suffix}`, { cache: "no-store", ...options });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw new Error(response.status === 401 ? "Your session expired. Sign in again." : body?.error ?? "Could not reach printer management.");
  }
  return body;
}

export function PrinterManager({ canWrite }: { canWrite: boolean }) {
  const [printers, setPrinters] = useState<WorkshopPrinter[]>([]);
  const [filter, setFilter] = useState<PrinterStatus | "ALL">("ALL");
  const [editor, setEditor] = useState<WorkshopPrinter | "new" | null>(null);
  const editorTrigger = useRef<HTMLButtonElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (editor || !editorTrigger.current) return;
    const trigger = editorTrigger.current;
    editorTrigger.current = null;
    (trigger.isConnected ? trigger : addButton.current)?.focus();
  }, [editor]);
  const [load, setLoad] = useState({ loading: true, error: "", attempt: 0 });
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    printerRequest<{ printers: WorkshopPrinter[] }>("", { signal: controller.signal }).then(
      ({ printers }) => {
        if (controller.signal.aborted) return;
        setPrinters(printers);
        setLoad({ loading: false, error: "", attempt });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setLoad({ loading: false, error: error instanceof Error ? error.message : "Could not load printers.", attempt });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const loading = load.loading || load.attempt !== attempt;
  const displayed = filter === "ALL" ? printers : printers.filter((printer) => printer.status === filter);
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

  function openEditor(value: WorkshopPrinter | "new", trigger: HTMLButtonElement) {
    editorTrigger.current = trigger;
    setEditor(value);
    setNotice("");
  }

  async function save(data: PrinterInput, existing?: WorkshopPrinter) {
    const { printer } = await printerRequest<{ printer: WorkshopPrinter }>(existing ? `/${encodeURIComponent(existing.id)}` : "", {
      method: existing ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(existing ? { ...data, version: existing.version } : data),
    });
    setPrinters((prev) => [...prev.filter((item) => item.id !== printer.id), printer].sort((a, b) => a.name.localeCompare(b.name)));
    setEditor(null);
    setNotice(`${printer.name} saved.`);
    setNow(Date.now());
    setFilter("ALL");
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold"><Printer aria-hidden="true" className="size-6" /> 3D Printers</h1>
          <p className="mt-1 max-w-2xl text-sm text-stone-600">Track what’s printing, when each printer may be free, and which machines need maintenance.</p>
          <p className="mt-1 text-xs text-stone-600">Statuses are updated by staff, not by the machines. An ETA never marks a printer available automatically.</p>
        </div>
        {canWrite && (
          <button ref={addButton} type="button" onClick={(event) => openEditor("new", event.currentTarget)}
            disabled={loading || Boolean(load.error) || Boolean(editor)} className="rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
            Add printer
          </button>
        )}
      </header>
      {notice && <p role="status" className="rounded-lg bg-emerald-50 px-4 py-2 text-sm text-emerald-900">{notice}</p>}
      {editor && <PrinterEditor key={editor === "new" ? "new" : editor.id} printer={editor === "new" ? undefined : editor}
        onCancel={() => setEditor(null)} onSave={save} />}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="text-sm font-semibold">Filter by status
          <select className={`ml-2 ${control}`} value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)} disabled={loading || Boolean(load.error)}>
            <option value="ALL">All statuses</option>
            {statuses.map((status) => <option key={status} value={status}>{PRINTER_STATUS_LABELS[status]}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => { setAttempt((n) => n + 1); setNotice(""); }} disabled={loading || Boolean(editor)}
          className={`inline-flex items-center gap-2 ${control}`}>
          <RefreshCw aria-hidden="true" className="size-4" /> Refresh
        </button>
      </div>
      {loading ? <p role="status" className="text-sm text-stone-700">Loading printers…</p> :
        load.error ? <p role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-800">{load.error}</p> : (
          <>
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Fleet status counts">
              {statuses.map((status) => (
                <div key={status} className={`rounded-xl p-3 ${statusColors[status]}`}>
                  <dt className="text-sm font-semibold">{PRINTER_STATUS_LABELS[status]}</dt>
                  <dd className="text-xl tabular-nums font-bold">{printers.filter((printer) => printer.status === status).length}</dd>
                </div>
              ))}
            </dl>
            {displayed.length === 0 ? (
              <p className="rounded-xl border border-stone-200 bg-white p-5 text-sm text-stone-600">
                {printers.length === 0 ? "No printers have been added yet." : "No printers match this status."}
              </p>
            ) : (
              <ul className="grid gap-4 xl:grid-cols-2">
                {displayed.map((printer) => (
                  <li key={printer.id} className="min-w-0 space-y-3 rounded-2xl border border-stone-200 bg-white p-5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 break-words"><h2 className="font-bold">{printer.name}</h2><p className="text-sm text-stone-600">{printer.model}</p></div>
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusColors[printer.status]}`}>{PRINTER_STATUS_LABELS[printer.status]}</span>
                    </div>
                    <dl className="grid gap-2 text-sm">
                      {printer.currentJob && <div className="break-words"><dt className="font-semibold">Current job</dt><dd>{printer.currentJob}</dd></div>}
                      <div><dt className="font-semibold">Availability</dt><dd>
                        {printer.availableAt ? (
                          <>
                            <time dateTime={printer.availableAt}>{format.format(new Date(printer.availableAt))}</time>
                            {Date.parse(printer.availableAt) <= now && <span className="ml-2 font-semibold text-amber-800">ETA passed · confirm status</span>}
                          </>
                        ) : printer.status === "AVAILABLE" ? "Available now" : "No estimate"}
                      </dd></div>
                      {printer.notes && <div className="whitespace-pre-wrap break-words"><dt className="font-semibold">Internal notes</dt><dd>{printer.notes}</dd></div>}
                    </dl>
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-3">
                      <p className="text-xs text-stone-600">Updated <time dateTime={printer.updatedAt}>{format.format(new Date(printer.updatedAt))}</time></p>
                      {canWrite && <button type="button" disabled={Boolean(editor)} onClick={(event) => openEditor(printer, event.currentTarget)}
                        aria-label={`Edit ${printer.name}`} className={control}>Edit</button>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
    </div>
  );
}
