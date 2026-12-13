import type { UploadedModelMetadata } from "@/types/custom-print";
import { getAllStoredModels } from "@/lib/storage/model-storage";

export interface R2UploadResult {
  provider: "cloudflare_r2" | "local_indexeddb_fallback";
  storageKey?: string;
  uploadAuthorization?: string;
  sha256Hash?: string;
}

async function readBlobHeaderHex(blob: Blob, byteCount = 64): Promise<string> {
  const slice = blob.slice(0, byteCount);
  const buffer = await slice.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

async function computeBlobSha256(blob: Blob): Promise<string | undefined> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    return undefined;
  }
  try {
    const buffer = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    const bytes = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  } catch {
    return undefined;
  }
}

function uploadBlobViaXhr(
  uploadUrl: string,
  blob: Blob,
  contentType: string,
  onProgress?: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl, true);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.setRequestHeader("If-None-Match", "*");

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
        onProgress(percent);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        if (onProgress) onProgress(100);
        resolve();
      } else {
        reject(
          new Error(
            `Cloud storage upload failed (HTTP ${xhr.status}). Please retry your submission.`
          )
        );
      }
    };

    xhr.onerror = () => {
      reject(
        new Error(
          "Network error while uploading 3D model to secure cloud storage. Please check your connection and retry."
        )
      );
    };

    xhr.onabort = () => {
      reject(new Error("3D model upload was cancelled. Please retry."));
    };

    xhr.send(blob);
  });
}

/**
 * Uploads the selected 3D model blob to private Cloudflare R2 via a server-signed URL
 * when R2 is configured, or falls back cleanly to local IndexedDB metadata in offline dev.
 */
export async function uploadModelToR2IfConfigured(
  modelFile: UploadedModelMetadata,
  customerEmail: string,
  idempotencyKey: string,
  existingAuthorization?: string,
  onProgress?: (percent: number) => void
): Promise<R2UploadResult> {
  // Reuse verified R2 key on retry after a transient submission failure
  if (modelFile.storageKey && existingAuthorization) {
    return {
      provider: "cloudflare_r2",
      storageKey: modelFile.storageKey,
      uploadAuthorization: existingAuthorization,
      sha256Hash: modelFile.sha256Hash,
    };
  }

  let blob: Blob | undefined = modelFile.blob;
  if (!blob) {
    const all = await getAllStoredModels().catch(() => []);
    blob = all.find((item) => item.id === modelFile.id)?.blob;
  }

  const headerHex = blob ? await readBlobHeaderHex(blob) : undefined;
  const sha256Hash = blob ? await computeBlobSha256(blob) : undefined;

  const presignRes = await fetch("/api/custom-print-requests/upload-url", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fileName: modelFile.name,
      fileSize: modelFile.size,
      contentType: modelFile.mimeType,
      customerEmail,
      idempotencyKey,
      ...(headerHex ? { headerHex } : {}),
    }),
  });

  const presignData = (await presignRes.json().catch(() => null)) as {
    success?: boolean;
    error?: string;
    provider?: "cloudflare_r2" | "local_indexeddb_fallback";
    uploadUrl?: string;
    fileKey?: string;
    contentType?: string;
    uploadAuthorization?: string;
  } | null;

  if (!presignRes.ok || !presignData?.success) {
    throw new Error(
      presignData?.error || "Unable to prepare secure 3D model upload."
    );
  }

  if (presignData.provider !== "cloudflare_r2") {
    return {
      provider: "local_indexeddb_fallback",
      sha256Hash,
    };
  }

  if (!presignData.uploadUrl || !presignData.fileKey) {
    throw new Error("Server did not return a valid R2 upload URL.");
  }

  if (!blob) {
    throw new Error(
      "Your 3D model file binary is no longer in browser memory. Please re-select the file in Step 1."
    );
  }

  await uploadBlobViaXhr(
    presignData.uploadUrl,
    blob,
    presignData.contentType || modelFile.mimeType || "application/octet-stream",
    onProgress
  );

  return {
    provider: "cloudflare_r2",
    storageKey: presignData.fileKey,
    uploadAuthorization: presignData.uploadAuthorization,
    sha256Hash,
  };
}
