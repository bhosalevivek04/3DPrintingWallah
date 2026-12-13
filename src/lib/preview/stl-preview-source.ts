import type { UploadedModelMetadata } from "@/types/custom-print";
import { getStoredModel } from "@/lib/storage/model-storage";

export function canPreviewStl(extension: string): boolean {
  return extension.toLowerCase() === ".stl";
}

export async function getStlPreviewBlob(
  model: Pick<UploadedModelMetadata, "id" | "blob">,
  getStored: typeof getStoredModel = getStoredModel,
  signal?: AbortSignal,
): Promise<Blob | null> {
  if (signal?.aborted) return null;
  if (model.blob) return model.blob;
  const stored = await getStored(model.id, signal);
  return signal?.aborted ? null : stored?.blob ?? null;
}
