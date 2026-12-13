"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { getStoredModel } from "@/lib/storage/model-storage";
import { canPreviewStl, getStlPreviewBlob } from "@/lib/preview/stl-preview-source";
import { MAX_STL_PREVIEW_BYTES } from "@/lib/preview/stl-preview-limits";
import type { StlPreviewGeometry } from "@/lib/preview/stl-preview";
import type { StlWorkerResponse } from "@/lib/preview/stl-preview.worker";
import type { UploadedModelMetadata } from "@/types/custom-print";

const StlViewport = dynamic(() => import("./stl-viewport"), {
  ssr: false,
  loading: () => <p role="status" className="px-4 py-10 text-sm">Starting the viewer…</p>,
});

type Result =
  | { id: string; geometry: StlPreviewGeometry }
  | { id: string; message: string };

const limitMessage = "This model exceeds the preview limit (24 MiB or 400,000 triangles). You can still use the original file if it meets the upload requirements.";

function dimension(value: number) {
  return value !== 0 && (value < 0.01 || value >= 1_000_000)
    ? value.toExponential(2)
    : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function CustomModelPreview({
  modelFile, className = "",
}: { modelFile: UploadedModelMetadata | null; className?: string }) {
  const [result, setResult] = useState<Result | null>(null);
  const id = modelFile?.id;
  const extension = modelFile?.extension;
  const blob = modelFile?.blob;
  const size = modelFile?.size;

  useEffect(() => {
    if (!id || !extension || !canPreviewStl(extension) || (size ?? 0) > MAX_STL_PREVIEW_BYTES) return;

    let cancelled = false;
    let finished = false;
    const controller = new AbortController();
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: Result) => {
      if (cancelled || finished) return;
      finished = true;
      if (timer !== undefined) clearTimeout(timer);
      worker?.terminate();
      if (!cancelled) setResult(value);
    };

    void (async () => {
      if (typeof Worker === "undefined") {
        finish({ id, message: "This browser cannot start the interactive preview. You can still use the original file." });
        return;
      }
      try {
        const selected = await getStlPreviewBlob({ id, blob }, getStoredModel, controller.signal);
        if (cancelled) return;
        if (!selected) {
          finish({ id, message: "The saved file is no longer in this browser. Re-select it to preview." });
          return;
        }
        if (selected.size > MAX_STL_PREVIEW_BYTES) {
          finish({ id, message: limitMessage });
          return;
        }
        worker = new Worker(new URL("../../lib/preview/stl-preview.worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = ({ data }: MessageEvent<StlWorkerResponse>) => {
          if (data.ok) finish({ id, geometry: data.geometry });
          else finish({ id, message: data.code === "limit" ? limitMessage : "This STL could not be previewed. Preview does not validate the file for printing." });
        };
        worker.onerror = () => finish({ id, message: "The preview could not start. You can still use the original file." });
        timer = setTimeout(() => finish({ id, message: "The preview took too long. You can continue with the original file." }), 15_000);
        worker.postMessage(selected);
      } catch {
        finish({ id, message: "The preview could not read this file. You can still continue without a preview." });
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
      worker?.terminate();
    };
  }, [id, extension, blob, size]);

  const current = result?.id === id ? result : null;
  const unsupported = modelFile && !canPreviewStl(modelFile.extension);
  const limited = modelFile && modelFile.size > MAX_STL_PREVIEW_BYTES;
  return (
    <section aria-label="3D model preview" className={"rounded-xl border border-[var(--border)] bg-white p-4 " + className}>
      <h3 className="text-sm font-bold text-[var(--foreground)]">3D model preview</h3>
      <p className="mb-3 mt-1 text-xs text-[var(--muted-foreground)]">Preview stays in this browser until you submit the request.</p>
      {modelFile && <p className="mb-2 break-all text-sm font-medium">{modelFile.name}</p>}
      {!modelFile ? (
        <p className="rounded-lg bg-[var(--muted)] p-4 text-sm">Choose an STL file to see an interactive preview.</p>
      ) : unsupported ? (
        <p role="status" className="rounded-lg bg-[var(--muted)] p-4 text-sm">Interactive preview currently supports STL only. You can still submit this accepted format.</p>
      ) : limited ? (
        <p role="status" className="rounded-lg bg-[var(--muted)] p-4 text-sm">{limitMessage}</p>
      ) : !current ? (
        <p role="status" className="rounded-lg bg-[var(--muted)] p-4 text-sm">Preparing your STL preview…</p>
      ) : "message" in current ? (
        <p role="status" className="rounded-lg bg-[var(--muted)] p-4 text-sm">{current.message}</p>
      ) : (
        <>
          <StlViewport key={current.id} geometry={current.geometry} />
          <p className="mt-3 text-xs text-[var(--muted-foreground)]">
            Approximate size (assuming mm): {current.geometry.size.map(dimension).join(" × ")} mm.
            STL files do not store units.
          </p>
        </>
      )}
    </section>
  );
}
