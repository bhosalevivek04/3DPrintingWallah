import { sanitizeString, ValidationResult } from "./contact-schema";
import { isValidEmail, isValidPhone } from "./order-schema";
import {
  CustomPrintSubmissionPayload,
  DimensionsUnit,
  MAX_MODEL_FILE_SIZE_BYTES,
  MAX_REFERENCE_IMAGE_SIZE_BYTES,
  PrintTechnology,
  SUPPORTED_3D_EXTENSIONS,
} from "@/types/custom-print";

import {
  isValidPrivateModelKey,
  normalizeModelMimeType,
  type SupportedModelExtension,
} from "@/services/storage-adapter";

export interface ValidatedCustomPrintInput extends CustomPrintSubmissionPayload {
  idempotencyKey?: string;
}

export interface ValidatedUploadUrlRequest {
  fileName: string;
  fileSize: number;
  mimeType: string;
  extension: SupportedModelExtension;
  customerEmail: string;
  idempotencyKey: string;
  headerHex?: string;
}

const ALLOWED_TECHNOLOGIES = new Set<PrintTechnology>(["resin", "fdm", "recommend"]);
const ALLOWED_UNITS = new Set<DimensionsUnit>(["mm", "cm", "inches"]);
const IDEMPOTENCY_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/;

function extractExtension(fileName: string): string {
  const idx = fileName.lastIndexOf(".");
  if (idx === -1) return "";
  return fileName.slice(idx).toLowerCase();
}

/**
 * Validates and sanitizes custom 3D printing request payloads.
 * Strictly guards file metadata and forbids claiming R2 storage keys when R2 is unconfigured.
 */
export function validateCustomPrintPayload(
  raw: unknown,
  options: {
    headerIdempotencyKey?: string | null;
    isR2Configured?: boolean;
  } = {}
): ValidationResult<ValidatedCustomPrintInput> & { firstError?: string } {
  if (!raw || typeof raw !== "object") {
    return {
      success: false,
      firstError: "Validation failed: Invalid request payload format.",
      errors: { form: "Invalid request payload format." },
    };
  }

  const body = raw as Record<string, unknown>;
  const errors: Record<string, string> = {};

  // 1. Model File Metadata Validation
  const rawModel = body.modelFile;
  if (!rawModel || typeof rawModel !== "object") {
    return {
      success: false,
      firstError: "Validation failed: 3D model file is required.",
      errors: { modelFile: "Missing model file." },
    };
  }

  const modelObj = rawModel as Record<string, unknown>;
  const rawName = sanitizeString(modelObj.name);
  const safeFileName = rawName.replace(/[\\/]/g, "_");
  if (!safeFileName || safeFileName.includes("..")) {
    return {
      success: false,
      firstError: "Validation failed: Valid 3D model file name is required.",
      errors: { modelFile: "Invalid model file name." },
    };
  }

  const derivedExt = extractExtension(safeFileName);
  const declaredExt = sanitizeString(modelObj.extension).toLowerCase();
  const ext = declaredExt || derivedExt;

  if (!(SUPPORTED_3D_EXTENSIONS as readonly string[]).includes(ext)) {
    return {
      success: false,
      firstError: `Validation failed: Unsupported file type "${ext || "unknown"}". Supported formats are ${SUPPORTED_3D_EXTENSIONS.join(", ")}.`,
      errors: { modelFile: "Unsupported file extension." },
    };
  }

  if (derivedExt && declaredExt && derivedExt !== declaredExt) {
    return {
      success: false,
      firstError: "Validation failed: File extension does not match file name.",
      errors: { modelFile: "Mismatched file extension." },
    };
  }

  const size = modelObj.size;
  if (
    typeof size !== "number" ||
    !Number.isFinite(size) ||
    size <= 0 ||
    size > MAX_MODEL_FILE_SIZE_BYTES
  ) {
    return {
      success: false,
      firstError:
        typeof size === "number" && size > MAX_MODEL_FILE_SIZE_BYTES
          ? "Validation failed: Model file size exceeds the 50 MB limit."
          : "Validation failed: Model file size must be a positive number of bytes.",
      errors: { modelFile: "Invalid file size." },
    };
  }

  const storageKey = sanitizeString(modelObj.storageKey);
  if (storageKey) {
    if (!options.isR2Configured) {
      return {
        success: false,
        firstError:
          "Validation failed: External cloud storage keys are not accepted because R2 object storage is not configured.",
        errors: { modelFile: "R2 storage not configured." },
      };
    }
    if (!isValidPrivateModelKey(storageKey)) {
      return {
        success: false,
        firstError: "Validation failed: Invalid R2 storage key format.",
        errors: { modelFile: "Invalid storageKey." },
      };
    }
  }

  const sha256HashRaw = sanitizeString(modelObj.sha256Hash).toLowerCase();
  const sha256Hash =
    sha256HashRaw && /^[a-f0-9]{64}$/.test(sha256HashRaw)
      ? sha256HashRaw
      : undefined;

  const modelId = sanitizeString(modelObj.id) || `model-${Date.now()}`;
  const formattedSize =
    sanitizeString(modelObj.formattedSize) || `${(size / (1024 * 1024)).toFixed(2)} MB`;
  const mimeType = sanitizeString(modelObj.mimeType) || "application/octet-stream";
  const uploadedAt =
    typeof modelObj.uploadedAt === "number" && Number.isFinite(modelObj.uploadedAt)
      ? modelObj.uploadedAt
      : Date.now();

  // Optional reference images metadata (no dataUrl blobs persisted)
  let referenceImages: CustomPrintSubmissionPayload["referenceImages"];
  if (body.referenceImages !== undefined) {
    if (!Array.isArray(body.referenceImages) || body.referenceImages.length > 5) {
      return {
        success: false,
        firstError: "Validation failed: Maximum 5 reference images allowed.",
        errors: { referenceImages: "Too many reference images." },
      };
    }
    referenceImages = [];
    for (const img of body.referenceImages) {
      if (!img || typeof img !== "object") continue;
      const imgObj = img as Record<string, unknown>;
      const imgName = sanitizeString(imgObj.name).replace(/[\\/]/g, "_");
      const imgSize = imgObj.size;
      if (
        !imgName ||
        typeof imgSize !== "number" ||
        !Number.isFinite(imgSize) ||
        imgSize <= 0 ||
        imgSize > MAX_REFERENCE_IMAGE_SIZE_BYTES
      ) {
        return {
          success: false,
          firstError: "Validation failed: Invalid reference image metadata or size (>10 MB).",
          errors: { referenceImages: "Invalid reference image." },
        };
      }
      referenceImages.push({
        id: sanitizeString(imgObj.id) || `ref-${Date.now()}`,
        name: imgName.slice(0, 120),
        size: imgSize,
        formattedSize: sanitizeString(imgObj.formattedSize) || `${Math.round(imgSize / 1024)} KB`,
      });
    }
  }

  // 2. Printing Requirements Validation
  const rawReq = body.requirements;
  if (!rawReq || typeof rawReq !== "object") {
    return {
      success: false,
      firstError: "Validation failed: Printing requirements are required.",
      errors: { requirements: "Missing requirements." },
    };
  }
  const reqObj = rawReq as Record<string, unknown>;

  const technology = sanitizeString(reqObj.technology) as PrintTechnology;
  if (!ALLOWED_TECHNOLOGIES.has(technology)) {
    errors.technology = "Please select a valid printing technology (fdm, resin, or recommend).";
  }

  const material = sanitizeString(reqObj.material);
  if (!material || material.length < 2 || material.length > 120) {
    errors.material = "Please specify a valid printing material.";
  }

  const color = sanitizeString(reqObj.color);
  if (!color || color.length > 60) {
    errors.color = "Please select a valid color option.";
  }

  const surfaceFinish = sanitizeString(reqObj.surfaceFinish);
  if (!surfaceFinish || surfaceFinish.length < 2 || surfaceFinish.length > 80) {
    errors.surfaceFinish = "Please select a valid surface finish.";
  }

  const quantity = reqObj.quantity;
  if (
    typeof quantity !== "number" ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > 1000
  ) {
    errors.quantity = "Minimum order quantity must be an integer between 1 and 1000.";
  }

  const rawDims = reqObj.dimensions;
  let dimensions: CustomPrintSubmissionPayload["requirements"]["dimensions"] = {
    useOriginal: true,
    unit: "mm",
  };

  if (rawDims && typeof rawDims === "object") {
    const dimObj = rawDims as Record<string, unknown>;
    const useOriginal = Boolean(dimObj.useOriginal);
    const unitRaw = sanitizeString(dimObj.unit) as DimensionsUnit;
    const unit = ALLOWED_UNITS.has(unitRaw) ? unitRaw : "mm";

    if (!useOriginal) {
      const width = typeof dimObj.width === "number" ? dimObj.width : undefined;
      const height = typeof dimObj.height === "number" ? dimObj.height : undefined;
      const depth = typeof dimObj.depth === "number" ? dimObj.depth : undefined;

      const hasValidDims =
        (width !== undefined && Number.isFinite(width) && width > 0 && width <= 10000) ||
        (height !== undefined && Number.isFinite(height) && height > 0 && height <= 10000) ||
        (depth !== undefined && Number.isFinite(depth) && depth > 0 && depth <= 10000);

      if (!hasValidDims) {
        errors.dimensions = "Custom dimensions must contain positive values (<= 10,000).";
      } else {
        dimensions = { useOriginal: false, width, height, depth, unit };
      }
    } else {
      dimensions = { useOriginal: true, unit };
    }
  }

  // 3. Customer Validation
  const rawCust = body.customer;
  if (!rawCust || typeof rawCust !== "object") {
    return {
      success: false,
      firstError: "Validation failed: Customer details are missing.",
      errors: { customer: "Missing customer details." },
    };
  }
  const custObj = rawCust as Record<string, unknown>;

  const fullName = sanitizeString(custObj.fullName);
  if (!fullName || fullName.length < 2 || fullName.length > 100) {
    errors.fullName = "Please provide your full name (2–100 characters).";
  }

  const email = sanitizeString(custObj.email).toLowerCase();
  if (!email || !isValidEmail(email)) {
    errors.email = "Please provide a valid email address.";
  }

  const phone = sanitizeString(custObj.phone);
  if (!phone || !isValidPhone(phone)) {
    errors.phone = "Please provide a valid 10-digit phone number.";
  }

  if (custObj.consentGiven !== true) {
    errors.consentGiven = "You must accept the quotation contact consent.";
  }

  const company = sanitizeString(custObj.company);
  if (company.length > 120) errors.company = "Company name is too long.";
  const city = sanitizeString(custObj.city);
  if (city.length > 100) errors.city = "City name is too long.";
  const pincode = sanitizeString(custObj.pincode);
  if (pincode && (pincode.length < 3 || pincode.length > 12)) {
    errors.pincode = "Please provide a valid postal/PIN code.";
  }

  // Optional idempotency key
  const rawKey = sanitizeString(options.headerIdempotencyKey ?? body.idempotencyKey);
  let idempotencyKey: string | undefined;
  if (rawKey) {
    if (!IDEMPOTENCY_PATTERN.test(rawKey)) {
      errors.idempotencyKey = "Invalid idempotency key format.";
    } else {
      idempotencyKey = rawKey;
    }
  }

  if (Object.keys(errors).length > 0) {
    return {
      success: false,
      firstError: `Validation failed: ${Object.values(errors)[0]}`,
      errors,
    };
  }

  return {
    success: true,
    data: {
      modelFile: {
        id: modelId.slice(0, 100),
        name: safeFileName.slice(0, 255),
        size,
        formattedSize: formattedSize.slice(0, 40),
        extension: ext,
        mimeType: mimeType.slice(0, 120),
        ...(storageKey ? { storageKey } : {}),
        ...(sha256Hash ? { sha256Hash } : {}),
        uploadedAt,
      },
      referenceImages,
      requirements: {
        technology,
        material,
        color: color as CustomPrintSubmissionPayload["requirements"]["color"],
        customColorDetails: sanitizeString(reqObj.customColorDetails).slice(0, 200) || undefined,
        surfaceFinish: surfaceFinish as CustomPrintSubmissionPayload["requirements"]["surfaceFinish"],
        customFinishDetails: sanitizeString(reqObj.customFinishDetails).slice(0, 200) || undefined,
        quantity: quantity as number,
        dimensions,
        additionalNotes: sanitizeString(reqObj.additionalNotes).slice(0, 2000) || undefined,
      },
      customer: {
        fullName,
        email,
        phone,
        company: company || undefined,
        city: city || undefined,
        pincode: pincode || undefined,
        additionalNotes: sanitizeString(custObj.additionalNotes).slice(0, 1000) || undefined,
        consentGiven: true,
      },
      idempotencyKey,
    },
  };
}

/**
 * Lightweight magic-byte / header validation for 3D CAD formats.
 */
export function validateModelFileMagicBytes(
  ext: SupportedModelExtension,
  headerBytes: Uint8Array
): boolean {
  if (headerBytes.length === 0) return false;

  switch (ext) {
    case ".glb":
      return (
        headerBytes.length >= 4 &&
        headerBytes[0] === 0x67 &&
        headerBytes[1] === 0x6c &&
        headerBytes[2] === 0x54 &&
        headerBytes[3] === 0x46
      );
    case ".3mf":
      return (
        headerBytes.length >= 4 &&
        headerBytes[0] === 0x50 &&
        headerBytes[1] === 0x4b &&
        headerBytes[2] === 0x03 &&
        headerBytes[3] === 0x04
      );
    case ".gltf": {
      const text = new TextDecoder("utf-8", { fatal: false })
        .decode(headerBytes)
        .trimStart();
      return text.startsWith("{");
    }
    case ".obj":
      return !headerBytes.includes(0);
    case ".stl":
      return true;
  }
}

export function validateUploadUrlRequestPayload(
  raw: unknown
): ValidationResult<ValidatedUploadUrlRequest> & { firstError?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      success: false,
      firstError: "Invalid JSON payload for upload URL request.",
      errors: { form: "Invalid payload." },
    };
  }

  const body = raw as Record<string, unknown>;
  const customerEmail = sanitizeString(body.customerEmail).toLowerCase();
  const uploadIdempotencyKey = sanitizeString(body.idempotencyKey);
  if (!isValidEmail(customerEmail) || !IDEMPOTENCY_PATTERN.test(uploadIdempotencyKey)) {
    return {
      success: false,
      firstError: "Customer email and valid request idempotency key are required.",
      errors: { authorization: "Invalid upload authorization details." },
    };
  }
  const rawName = sanitizeString(body.fileName);
  const safeFileName = rawName.replace(/[\\/]/g, "_");

  if (!safeFileName || safeFileName.includes("..")) {
    return {
      success: false,
      firstError: "A valid 3D model file name is required.",
      errors: { fileName: "Invalid file name." },
    };
  }

  const ext = extractExtension(safeFileName);
  if (!(SUPPORTED_3D_EXTENSIONS as readonly string[]).includes(ext)) {
    return {
      success: false,
      firstError: `Unsupported file type "${ext || "unknown"}". Supported formats: ${SUPPORTED_3D_EXTENSIONS.join(", ")}.`,
      errors: { fileName: "Unsupported extension." },
    };
  }

  const fileSize = body.fileSize;
  if (
    typeof fileSize !== "number" ||
    !Number.isFinite(fileSize) ||
    fileSize <= 0 ||
    fileSize > MAX_MODEL_FILE_SIZE_BYTES
  ) {
    return {
      success: false,
      firstError:
        typeof fileSize === "number" && fileSize > MAX_MODEL_FILE_SIZE_BYTES
          ? "Model file size exceeds the 50 MB limit."
          : "Model file size must be greater than 0 bytes.",
      errors: { fileSize: "Invalid file size." },
    };
  }

  const headerHexRaw = sanitizeString(body.headerHex).toLowerCase();
  if (headerHexRaw) {
    if (!/^[a-f0-9]{2,128}$/.test(headerHexRaw) || headerHexRaw.length % 2 !== 0) {
      return {
        success: false,
        firstError: "Invalid file header signature.",
        errors: { headerHex: "Invalid headerHex." },
      };
    }
    const bytes = new Uint8Array(headerHexRaw.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(headerHexRaw.slice(i * 2, i * 2 + 2), 16);
    }
    if (!validateModelFileMagicBytes(ext as SupportedModelExtension, bytes)) {
      return {
        success: false,
        firstError: `File content does not match the declared "${ext}" 3D model format.`,
        errors: { fileName: "File signature mismatch." },
      };
    }
  }

  const mimeType = normalizeModelMimeType(
    ext as SupportedModelExtension,
    sanitizeString(body.contentType)
  );

  return {
    success: true,
    data: {
      fileName: safeFileName.slice(0, 140),
      fileSize,
      mimeType,
      extension: ext as SupportedModelExtension,
      customerEmail,
      idempotencyKey: uploadIdempotencyKey,
      ...(headerHexRaw ? { headerHex: headerHexRaw } : {}),
    },
    errors: {},
  };
}
