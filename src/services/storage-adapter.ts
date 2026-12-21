import {
  createR2PresignedUrl,
  signR2RequestHeaders,
  type R2Credentials,
} from "@/lib/storage/r2-sigv4";

/**
 * Private Object Storage Adapter for Cloudflare R2 (`newtronlabs-models-private`).
 *
 * - Never exposes R2 credentials or public bucket URLs to browser bundles.
 * - Uses AWS Signature Version 4 (SigV4) presigned PUT/GET URLs and signed HEAD checks.
 * - Falls back cleanly to `local_indexeddb_fallback` only when R2 credentials are unconfigured.
 */

export const SUPPORTED_MODEL_EXTENSIONS = [
  ".stl",
  ".obj",
  ".3mf",
  ".glb",
  ".gltf",
] as const;
export type SupportedModelExtension = (typeof SUPPORTED_MODEL_EXTENSIONS)[number];

export const MAX_MODEL_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB limit
export const PRESIGNED_UPLOAD_EXPIRY_SECONDS = 15 * 60; // 15 minutes
export const PRESIGNED_DOWNLOAD_EXPIRY_SECONDS = 2 * 60; // 2 minutes

const SAFE_R2_KEY_PATTERN = /^models\/\d{8}\/[a-zA-Z0-9._-]{8,180}$/;

const ALLOWED_MIME_BY_EXTENSION: Record<SupportedModelExtension, readonly string[]> = {
  ".stl": [
    "model/stl",
    "application/sla",
    "application/vnd.ms-pki.stl",
    "application/octet-stream",
  ],
  ".obj": ["model/obj", "text/plain", "application/octet-stream"],
  ".3mf": [
    "model/3mf",
    "application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
    "application/zip",
    "application/octet-stream",
  ],
  ".glb": ["model/gltf-binary", "application/octet-stream"],
  ".gltf": ["model/gltf+json", "application/json", "application/octet-stream"],
};

export interface SignedUploadUrlResult {
  isConfigured: boolean;
  provider: "cloudflare_r2" | "local_indexeddb_fallback";
  uploadUrl?: string;
  fileKey?: string;
  contentType?: string;
  expiresInSeconds?: number;
  instructions: string;
}

export interface R2HeadObjectResult {
  exists: boolean;
  contentLength?: number;
  contentType?: string;
  etag?: string;
}

export interface IObjectStorageAdapter {
  isConfigured(): boolean;
  getSignedUploadUrl(
    fileName: string,
    fileSizeBytes: number,
    contentType: string
  ): Promise<SignedUploadUrlResult>;
  headObject(fileKey: string): Promise<R2HeadObjectResult>;
  readObjectHeader(fileKey: string): Promise<Uint8Array | null>;
  getSignedDownloadUrl(
    fileKey: string,
    downloadFileName?: string,
    expiresInSeconds?: number
  ): Promise<string | null>;
}

export function normalizeModelMimeType(
  ext: SupportedModelExtension,
  rawMimeType?: string
): string {
  const cleaned = (rawMimeType || "").trim().toLowerCase().split(";")[0];
  const allowed = ALLOWED_MIME_BY_EXTENSION[ext];
  if (cleaned && allowed.includes(cleaned)) {
    return cleaned;
  }
  return allowed[0] || "application/octet-stream";
}

export function isValidPrivateModelKey(fileKey: string): boolean {
  if (!fileKey || fileKey.includes("..") || fileKey.startsWith("/")) {
    return false;
  }
  return SAFE_R2_KEY_PATTERN.test(fileKey);
}

export function generatePrivateModelObjectKey(fileName: string): string {
  const now = new Date();
  const dateFolder = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}${String(now.getUTCDate()).padStart(2, "0")}`;
  const safeBase = fileName
    .replace(/[\\/]/g, "_")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/\.{2,}/g, ".")
    .slice(-80);
  const uniquePrefix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `models/${dateFolder}/${uniquePrefix}-${safeBase || "model.stl"}`;
}

export class CloudflareR2StorageAdapter implements IObjectStorageAdapter {
  private readonly credentialsOverride?: R2Credentials | null;
  private readonly fetchFn: typeof fetch;

  constructor(options?: {
    credentialsOverride?: R2Credentials | null;
    fetchFn?: typeof fetch;
  }) {
    this.credentialsOverride = options?.credentialsOverride;
    this.fetchFn = options?.fetchFn ?? fetch;
  }

  private getCredentials(): R2Credentials | null {
    if (this.credentialsOverride !== undefined) {
      return this.credentialsOverride;
    }
    const accountId = process.env.R2_ACCOUNT_ID?.trim();
    const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
    const bucketName = process.env.R2_BUCKET_NAME?.trim();

    if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
      return null;
    }
    return { accountId, accessKeyId, secretAccessKey, bucketName };
  }

  isConfigured(): boolean {
    return this.getCredentials() !== null;
  }

  async getSignedUploadUrl(
    fileName: string,
    fileSizeBytes: number,
    contentType: string
  ): Promise<SignedUploadUrlResult> {
    const cleanName = fileName.trim();
    const dotIdx = cleanName.lastIndexOf(".");
    const ext = dotIdx >= 0 ? cleanName.slice(dotIdx).toLowerCase() : "";

    if (!SUPPORTED_MODEL_EXTENSIONS.includes(ext as SupportedModelExtension)) {
      throw new Error(
        `Unsupported model extension "${ext || "unknown"}". Allowed: ${SUPPORTED_MODEL_EXTENSIONS.join(", ")}`
      );
    }

    if (
      !Number.isFinite(fileSizeBytes) ||
      fileSizeBytes <= 0 ||
      fileSizeBytes > MAX_MODEL_FILE_SIZE_BYTES
    ) {
      throw new Error(
        fileSizeBytes > MAX_MODEL_FILE_SIZE_BYTES
          ? `File size ${(fileSizeBytes / (1024 * 1024)).toFixed(1)} MB exceeds the 50 MB limit.`
          : "File size must be greater than 0 bytes."
      );
    }

    const creds = this.getCredentials();
    if (!creds) {
      return {
        isConfigured: false,
        provider: "local_indexeddb_fallback",
        instructions:
          "Cloudflare R2 is not configured. The 3D model is cached locally in browser IndexedDB.",
      };
    }

    const normalizedMime = normalizeModelMimeType(
      ext as SupportedModelExtension,
      contentType
    );
    const fileKey = generatePrivateModelObjectKey(cleanName);

    const uploadUrl = await createR2PresignedUrl({
      creds,
      method: "PUT",
      objectKey: fileKey,
      expiresInSeconds: PRESIGNED_UPLOAD_EXPIRY_SECONDS,
      contentType: normalizedMime,
      ifNoneMatch: "*",
    });

    return {
      isConfigured: true,
      provider: "cloudflare_r2",
      uploadUrl,
      fileKey,
      contentType: normalizedMime,
      expiresInSeconds: PRESIGNED_UPLOAD_EXPIRY_SECONDS,
      instructions:
        "Upload model bytes directly to private Cloudflare R2 via signed HTTP PUT.",
    };
  }

  async headObject(fileKey: string): Promise<R2HeadObjectResult> {
    if (!isValidPrivateModelKey(fileKey)) {
      return { exists: false };
    }

    const creds = this.getCredentials();
    if (!creds) {
      return { exists: false };
    }

    const signed = await signR2RequestHeaders({
      creds,
      method: "HEAD",
      objectKey: fileKey,
    });

    const response = await this.fetchFn(signed.url, {
      method: "HEAD",
      headers: signed.headers,
      cache: "no-store",
    });

    if (!response.ok) {
      return { exists: false };
    }

    const rawLength = response.headers.get("content-length");
    const parsedLength = rawLength ? Number(rawLength) : undefined;

    return {
      exists: true,
      contentLength:
        parsedLength !== undefined && Number.isFinite(parsedLength)
          ? parsedLength
          : undefined,
      contentType: response.headers.get("content-type") || undefined,
      etag: response.headers.get("etag") || undefined,
    };
  }

  async readObjectHeader(fileKey: string): Promise<Uint8Array | null> {
    if (!isValidPrivateModelKey(fileKey)) return null;
    const url = await this.getSignedDownloadUrl(fileKey, "header-check", 60);
    if (!url) return null;
    const response = await this.fetchFn(url, {
      method: "GET",
      headers: { Range: "bytes=0-63" },
      cache: "no-store",
    });
    if (response.status !== 206 && !response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 64) return null;
    return bytes;
  }

  async getSignedDownloadUrl(
    fileKey: string,
    downloadFileName?: string,
    expiresInSeconds: number = PRESIGNED_DOWNLOAD_EXPIRY_SECONDS
  ): Promise<string | null> {
    if (!isValidPrivateModelKey(fileKey)) {
      return null;
    }

    const creds = this.getCredentials();
    if (!creds) {
      return null;
    }

    const safeDownloadName = (downloadFileName || fileKey.split("/").pop() || "model.stl")
      .replace(/[\\/"\r\n]/g, "_")
      .slice(0, 120);

    return createR2PresignedUrl({
      creds,
      method: "GET",
      objectKey: fileKey,
      expiresInSeconds,
      queryParams: {
        "response-content-disposition": `attachment; filename="${safeDownloadName}"`,
      },
    });
  }
}

export const objectStorageAdapter = new CloudflareR2StorageAdapter();
