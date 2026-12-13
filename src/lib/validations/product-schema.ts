import { sanitizeString, type ValidationResult } from "./contact-schema";
import type {
  Product,
  ProductAvailability,
  ProductCategory,
  ProductSpecification,
} from "@/types/product";

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKU_PATTERN = /^[a-zA-Z0-9_-]{2,64}$/;
const LOCAL_IMAGE_PATTERN = /^\/images\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;
const RELATIVE_HREF_PATTERN = /^\/(?:shop|custom)\/[a-zA-Z0-9/_-]+$/;

export const ALLOWED_AVAILABILITY_VALUES: readonly ProductAvailability[] = [
  "in_stock",
  "low_stock",
  "out_of_stock",
  "made_to_order",
];

export const ALLOWED_BADGE_VARIANTS = [
  "new",
  "sample",
  "coming-soon",
  "bestseller",
] as const;

export type ValidBadgeVariant = (typeof ALLOWED_BADGE_VARIANTS)[number];

export interface ValidatedCreateProductInput {
  name: string;
  sku?: string;
  slug?: string;
  category: ProductCategory | string;
  categoryLabel?: string;
  subcategory?: string;
  tagline: string;
  description: string;
  shortDescription: string;
  price: number | null;
  originalPrice: number | null;
  priceDisplay: string;
  isQuoteBased: boolean;
  availability: ProductAvailability;
  available: boolean;
  stockQuantity: number;
  lowStockThreshold: number;
  trackInventory: boolean;
  allowBackorders: boolean;
  featured: boolean;
  bestseller: boolean;
  newArrival: boolean;
  imageAlt: string;
  badge?: string | null;
  badgeVariant?: ValidBadgeVariant | null;
  material?: string;
  dimensions?: string;
  weight?: string;
  printingTechnology?: string;
  finish?: string;
  colors: string[];
  tags: string[];
  features: string[];
  specifications: ProductSpecification[];
  productionTime?: string;
  href?: string;
  images: string[];
}

export type ValidatedUpdateProductInput = Partial<ValidatedCreateProductInput> & {
  slug?: string;
  badge?: string | null;
  badgeVariant?: ValidBadgeVariant | null;
};

export function normalizeAvailability(
  raw: unknown
): ProductAvailability | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  switch (trimmed) {
    case "in_stock":
    case "Ready to Order":
      return "in_stock";
    case "low_stock":
      return "low_stock";
    case "out_of_stock":
    case "Out of Stock":
      return "out_of_stock";
    case "made_to_order":
    case "Made to Order":
      return "made_to_order";
    default:
      return undefined;
  }
}

export function isValidProductImageUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500 || trimmed.includes("..")) {
    return false;
  }
  if (LOCAL_IMAGE_PATTERN.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function sanitizeStringArray(
  raw: unknown,
  fieldLabel: string,
  maxItems: number,
  maxLength: number,
  errors: Record<string, string>,
  errorKey: string
): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    errors[errorKey] = `${fieldLabel} must be an array of strings.`;
    return undefined;
  }
  if (raw.length > maxItems) {
    errors[errorKey] = `${fieldLabel} cannot exceed ${maxItems} entries.`;
    return undefined;
  }
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      errors[errorKey] = `All entries in ${fieldLabel} must be text.`;
      return undefined;
    }
    const clean = sanitizeString(item);
    if (!clean) continue;
    if (clean.length > maxLength) {
      errors[errorKey] = `${fieldLabel} entries must be at most ${maxLength} characters.`;
      return undefined;
    }
    if (!result.includes(clean)) {
      result.push(clean);
    }
  }
  return result;
}

function sanitizeSpecifications(
  raw: unknown,
  errors: Record<string, string>
): ProductSpecification[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    errors.specifications = "Specifications must be an array.";
    return undefined;
  }
  if (raw.length > 30) {
    errors.specifications = "Specifications cannot exceed 30 entries.";
    return undefined;
  }
  const result: ProductSpecification[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      errors.specifications = "Each specification must have a label and value.";
      return undefined;
    }
    const rec = entry as Record<string, unknown>;
    const label = sanitizeString(rec.label);
    const value = sanitizeString(rec.value);
    if (!label && !value) continue;
    if (!label || !value) {
      errors.specifications = "Each specification requires both a non-empty label and value.";
      return undefined;
    }
    if (label.length > 100 || value.length > 300) {
      errors.specifications = "Specification labels (100 chars) or values (300 chars) are too long.";
      return undefined;
    }
    result.push({ label, value });
  }
  return result;
}

function sanitizeImages(
  raw: unknown,
  errors: Record<string, string>,
  requireAtLeastOne: boolean
): string[] | undefined {
  if (raw === undefined) {
    if (requireAtLeastOne) {
      errors.images = "At least one valid product image URL is required.";
    }
    return undefined;
  }
  if (!Array.isArray(raw)) {
    errors.images = "Product images must be an array of image paths or HTTPS URLs.";
    return undefined;
  }
  if (raw.length > 12) {
    errors.images = "A maximum of 12 product images is allowed.";
    return undefined;
  }
  const cleaned: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      errors.images = "Each image entry must be a string URL or local /images/... path.";
      return undefined;
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!isValidProductImageUrl(trimmed)) {
      errors.images =
        "Invalid image URL. Only local /images/... paths or https:// URLs are permitted.";
      return undefined;
    }
    if (!cleaned.includes(trimmed)) {
      cleaned.push(trimmed);
    }
  }
  if (requireAtLeastOne && cleaned.length === 0) {
    errors.images = "At least one valid product image URL is required.";
    return undefined;
  }
  return cleaned;
}

function parseFinitePrice(
  raw: unknown,
  fieldKey: string,
  fieldLabel: string,
  allowNull: boolean,
  errors: Record<string, string>,
  required = false
): number | null | undefined {
  if (raw === undefined) {
    if (required) {
      errors[fieldKey] = `${fieldLabel} is required for standard priced products.`;
    }
    return undefined;
  }
  if (raw === null || raw === "") {
    if (allowNull) return null;
    errors[fieldKey] = `${fieldLabel} is required for standard priced products.`;
    return undefined;
  }
  const parsed = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 10_000_000) {
    errors[fieldKey] = `${fieldLabel} must be a valid number between ₹1 and ₹1,00,00,000.`;
    return undefined;
  }
  return Math.round(parsed * 100) / 100;
}

function parseIntField(
  raw: unknown,
  fieldKey: string,
  fieldLabel: string,
  min: number,
  max: number,
  errors: Record<string, string>
): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    errors[fieldKey] = `${fieldLabel} must be an integer between ${min} and ${max}.`;
    return undefined;
  }
  return parsed;
}

export function validateCreateProductPayload(
  raw: unknown
): ValidationResult<ValidatedCreateProductInput> & { firstError?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      success: false,
      firstError: "Invalid JSON payload for product creation.",
      errors: { form: "Invalid JSON payload." },
    };
  }

  const body = raw as Record<string, unknown>;
  const errors: Record<string, string> = {};

  const name = sanitizeString(body.name);
  if (!name || name.length < 2 || name.length > 160) {
    errors.name = "Product name must be between 2 and 160 characters.";
  }

  let slug: string | undefined;
  if (body.slug !== undefined && String(body.slug).trim() !== "") {
    slug = String(body.slug).trim().toLowerCase();
    if (slug.length < 2 || slug.length > 120 || !SLUG_PATTERN.test(slug)) {
      errors.slug =
        "Slug must be 2-120 characters of lowercase letters, numbers, and hyphens.";
    }
  }

  let sku: string | undefined;
  if (body.sku !== undefined && String(body.sku).trim() !== "") {
    sku = sanitizeString(body.sku);
    if (!SKU_PATTERN.test(sku)) {
      errors.sku =
        "SKU must be 2-64 characters containing only letters, numbers, hyphens, or underscores.";
    }
  }

  const category = sanitizeString(body.category);
  if (!category || category.length < 2 || category.length > 80) {
    errors.category = "A valid category is required.";
  }

  const subcategory = sanitizeString(body.subcategory) || undefined;
  if (subcategory && subcategory.length > 80) {
    errors.subcategory = "Subcategory cannot exceed 80 characters.";
  }

  const categoryLabel = sanitizeString(body.categoryLabel) || undefined;
  if (categoryLabel && categoryLabel.length > 80) {
    errors.categoryLabel = "Category label cannot exceed 80 characters.";
  }

  const isQuoteBased = body.isQuoteBased === true;

  let price: number | null = null;
  if (!isQuoteBased) {
    const parsedPrice = parseFinitePrice(body.price, "price", "Price", false, errors, true);
    price = parsedPrice ?? null;
  }

  let originalPrice: number | null = null;
  if (
    !isQuoteBased &&
    body.originalPrice !== undefined &&
    body.originalPrice !== null &&
    body.originalPrice !== "" &&
    Number(body.originalPrice) !== 0
  ) {
    const parsedOrig = parseFinitePrice(
      body.originalPrice,
      "originalPrice",
      "Original price",
      true,
      errors
    );
    originalPrice = parsedOrig ?? null;
  }

  const rawPriceDisplay = sanitizeString(body.priceDisplay);
  const priceDisplay = isQuoteBased
    ? rawPriceDisplay || "Custom Quote"
    : rawPriceDisplay || (price !== null ? `₹${price.toLocaleString("en-IN")}` : "₹0");

  let availability: ProductAvailability = "in_stock";
  if (body.availability !== undefined) {
    const normalizedAvail = normalizeAvailability(body.availability);
    if (!normalizedAvail) {
      errors.availability =
        "Availability must be one of: in_stock, low_stock, out_of_stock, made_to_order.";
    } else {
      availability = normalizedAvail;
    }
  }

  const stockQuantity =
    body.stockQuantity !== undefined
      ? (parseIntField(body.stockQuantity, "stockQuantity", "Stock quantity", 0, 1_000_000, errors) ?? 0)
      : 15;

  const lowStockThreshold =
    body.lowStockThreshold !== undefined
      ? (parseIntField(
          body.lowStockThreshold,
          "lowStockThreshold",
          "Low-stock threshold",
          0,
          100_000,
          errors
        ) ?? 5)
      : 5;

  const tagline =
    sanitizeString(body.tagline) || "Custom precision crafted 3D creation.";
  if (tagline.length > 240) {
    errors.tagline = "Tagline cannot exceed 240 characters.";
  }

  const shortDescription =
    sanitizeString(body.shortDescription) || tagline.slice(0, 240);
  if (shortDescription.length > 500) {
    errors.shortDescription = "Short description cannot exceed 500 characters.";
  }

  const description =
    sanitizeString(body.description) ||
    "Detailed 3D printed object created with high-durability infill.";
  if (description.length > 5000) {
    errors.description = "Description cannot exceed 5000 characters.";
  }

  const images =
    sanitizeImages(body.images, errors, true) ?? ["/images/product-ribbed-planter.webp"];

  const specifications = sanitizeSpecifications(body.specifications, errors) ?? [];
  const colors =
    sanitizeStringArray(body.colors, "Colors", 20, 60, errors, "colors") ?? [
      "Matte Black",
      "White",
    ];
  const tags =
    sanitizeStringArray(body.tags, "Tags", 25, 40, errors, "tags")?.map((t) =>
      t.toLowerCase()
    ) ?? ["3dprint"];
  const features =
    sanitizeStringArray(body.features, "Features", 20, 140, errors, "features") ?? [];

  let badgeVariant: ValidBadgeVariant | null | undefined;
  if (body.badgeVariant !== undefined && body.badgeVariant !== null && body.badgeVariant !== "") {
    const bv = sanitizeString(body.badgeVariant) as ValidBadgeVariant;
    if (!ALLOWED_BADGE_VARIANTS.includes(bv)) {
      errors.badgeVariant =
        "Badge variant must be one of: new, sample, coming-soon, bestseller.";
    } else {
      badgeVariant = bv;
    }
  } else if (body.badgeVariant === null || body.badgeVariant === "") {
    badgeVariant = null;
  }

  const badge =
    body.badge === null
      ? null
      : sanitizeString(body.badge)
      ? sanitizeString(body.badge).slice(0, 40)
      : null;

  let href: string | undefined;
  if (body.href !== undefined && String(body.href).trim() !== "") {
    const cleanHref = sanitizeString(body.href);
    if (!RELATIVE_HREF_PATTERN.test(cleanHref)) {
      errors.href = "Href must be a safe internal /shop/... or /custom/... path.";
    } else {
      href = cleanHref;
    }
  }

  const firstError = Object.values(errors)[0];
  if (firstError) {
    return { success: false, firstError, errors };
  }

  return {
    success: true,
    data: {
      name,
      sku,
      slug,
      category,
      categoryLabel,
      subcategory,
      tagline,
      description,
      shortDescription,
      price,
      originalPrice,
      priceDisplay,
      isQuoteBased,
      availability,
      available: typeof body.available === "boolean" ? body.available : availability !== "out_of_stock",
      stockQuantity,
      lowStockThreshold,
      trackInventory: typeof body.trackInventory === "boolean" ? body.trackInventory : true,
      allowBackorders: typeof body.allowBackorders === "boolean" ? body.allowBackorders : false,
      featured: body.featured === true,
      bestseller: body.bestseller === true,
      newArrival: typeof body.newArrival === "boolean" ? body.newArrival : true,
      imageAlt: sanitizeString(body.imageAlt).slice(0, 180) || name,
      badge,
      badgeVariant,
      material: sanitizeString(body.material).slice(0, 120) || undefined,
      dimensions: sanitizeString(body.dimensions).slice(0, 120) || undefined,
      weight: sanitizeString(body.weight).slice(0, 80) || undefined,
      printingTechnology: sanitizeString(body.printingTechnology).slice(0, 120) || undefined,
      finish: sanitizeString(body.finish).slice(0, 120) || undefined,
      colors,
      tags,
      features,
      specifications,
      productionTime: sanitizeString(body.productionTime).slice(0, 100) || undefined,
      href,
      images,
    },
    errors: {},
  };
}

export function validateUpdateProductPayload(
  raw: unknown,
  existingProduct?: Pick<Product, "isQuoteBased" | "price" | "priceDisplay">
): ValidationResult<ValidatedUpdateProductInput> & { firstError?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      success: false,
      firstError: "Invalid JSON payload for product update.",
      errors: { form: "Invalid JSON payload." },
    };
  }

  const body = raw as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const updates: ValidatedUpdateProductInput = {};

  if (body.name !== undefined) {
    const name = sanitizeString(body.name);
    if (!name || name.length < 2 || name.length > 160) {
      errors.name = "Product name must be between 2 and 160 characters.";
    } else {
      updates.name = name;
    }
  }

  if (body.slug !== undefined) {
    const slug = String(body.slug).trim().toLowerCase();
    if (slug.length < 2 || slug.length > 120 || !SLUG_PATTERN.test(slug)) {
      errors.slug =
        "Slug must be 2-120 characters of lowercase letters, numbers, and hyphens.";
    } else {
      updates.slug = slug;
    }
  }

  if (body.sku !== undefined) {
    const sku = sanitizeString(body.sku);
    if (!SKU_PATTERN.test(sku)) {
      errors.sku =
        "SKU must be 2-64 characters containing only letters, numbers, hyphens, or underscores.";
    } else {
      updates.sku = sku;
    }
  }

  if (body.category !== undefined) {
    const category = sanitizeString(body.category);
    if (!category || category.length < 2 || category.length > 80) {
      errors.category = "A valid category is required.";
    } else {
      updates.category = category;
    }
  }

  if (body.categoryLabel !== undefined) {
    const cl = sanitizeString(body.categoryLabel);
    if (cl.length > 80) {
      errors.categoryLabel = "Category label cannot exceed 80 characters.";
    } else {
      updates.categoryLabel = cl || undefined;
    }
  }

  if (body.subcategory !== undefined) {
    const sub = sanitizeString(body.subcategory);
    if (sub.length > 80) {
      errors.subcategory = "Subcategory cannot exceed 80 characters.";
    } else {
      updates.subcategory = sub || undefined;
    }
  }

  if (body.isQuoteBased !== undefined && typeof body.isQuoteBased !== "boolean") {
    errors.isQuoteBased = "isQuoteBased must be a boolean.";
  }

  const effectiveIsQuoteBased =
    typeof body.isQuoteBased === "boolean"
      ? body.isQuoteBased
      : existingProduct?.isQuoteBased ?? false;

  if (typeof body.isQuoteBased === "boolean") {
    updates.isQuoteBased = body.isQuoteBased;
  }

  if (effectiveIsQuoteBased) {
    updates.price = null;
    updates.originalPrice = null;
    if (body.priceDisplay !== undefined) {
      updates.priceDisplay = sanitizeString(body.priceDisplay) || "Custom Quote";
    } else if (
      typeof body.isQuoteBased === "boolean" &&
      body.isQuoteBased &&
      existingProduct &&
      !existingProduct.isQuoteBased
    ) {
      updates.priceDisplay = "Custom Quote";
    }
  } else {
    // Switching from quote-based to priced requires a valid numeric price
    const switchingToPriced =
      typeof body.isQuoteBased === "boolean" &&
      body.isQuoteBased === false &&
      existingProduct?.isQuoteBased === true;

    if (body.price !== undefined || switchingToPriced) {
      const parsed = parseFinitePrice(
        body.price,
        "price",
        "Price",
        false,
        errors,
        switchingToPriced
      );
      if (parsed !== undefined) {
        updates.price = parsed;
      }
    }

    if (body.originalPrice !== undefined) {
      if (
        body.originalPrice === null ||
        body.originalPrice === "" ||
        Number(body.originalPrice) === 0
      ) {
        updates.originalPrice = null;
      } else {
        const parsedOrig = parseFinitePrice(
          body.originalPrice,
          "originalPrice",
          "Original price",
          true,
          errors
        );
        if (parsedOrig !== undefined) {
          updates.originalPrice = parsedOrig;
        }
      }
    }

    if (body.priceDisplay !== undefined) {
      const pd = sanitizeString(body.priceDisplay);
      if (pd.length > 60) {
        errors.priceDisplay = "Price display label cannot exceed 60 characters.";
      } else if (pd) {
        updates.priceDisplay = pd;
      }
    } else if (updates.price !== undefined && updates.price !== null) {
      updates.priceDisplay = `₹${updates.price.toLocaleString("en-IN")}`;
    }
  }

  if (body.availability !== undefined) {
    const normalized = normalizeAvailability(body.availability);
    if (!normalized) {
      errors.availability =
        "Availability must be one of: in_stock, low_stock, out_of_stock, made_to_order.";
    } else {
      updates.availability = normalized;
    }
  }

  if (body.available !== undefined) {
    if (typeof body.available !== "boolean") {
      errors.available = "available must be a boolean.";
    } else {
      updates.available = body.available;
    }
  }

  if (body.stockQuantity !== undefined) {
    const sq = parseIntField(
      body.stockQuantity,
      "stockQuantity",
      "Stock quantity",
      0,
      1_000_000,
      errors
    );
    if (sq !== undefined) updates.stockQuantity = sq;
  }

  if (body.lowStockThreshold !== undefined) {
    const lt = parseIntField(
      body.lowStockThreshold,
      "lowStockThreshold",
      "Low-stock threshold",
      0,
      100_000,
      errors
    );
    if (lt !== undefined) updates.lowStockThreshold = lt;
  }

  for (const boolKey of [
    "trackInventory",
    "allowBackorders",
    "featured",
    "bestseller",
    "newArrival",
  ] as const) {
    if (body[boolKey] !== undefined) {
      if (typeof body[boolKey] !== "boolean") {
        errors[boolKey] = `${boolKey} must be a boolean.`;
      } else {
        updates[boolKey] = body[boolKey] as boolean;
      }
    }
  }

  if (body.tagline !== undefined) {
    const val = sanitizeString(body.tagline);
    if (!val || val.length > 240) {
      errors.tagline = "Tagline must be between 1 and 240 characters.";
    } else {
      updates.tagline = val;
    }
  }

  if (body.shortDescription !== undefined) {
    const val = sanitizeString(body.shortDescription);
    if (val.length > 500) {
      errors.shortDescription = "Short description cannot exceed 500 characters.";
    } else {
      updates.shortDescription = val;
    }
  }

  if (body.description !== undefined) {
    const val = sanitizeString(body.description);
    if (!val || val.length > 5000) {
      errors.description = "Description must be between 1 and 5000 characters.";
    } else {
      updates.description = val;
    }
  }

  if (body.imageAlt !== undefined) {
    const val = sanitizeString(body.imageAlt);
    if (!val || val.length > 180) {
      errors.imageAlt = "Image alt text must be between 1 and 180 characters.";
    } else {
      updates.imageAlt = val;
    }
  }

  if (body.images !== undefined) {
    const images = sanitizeImages(body.images, errors, true);
    if (images) updates.images = images;
  }

  if (body.specifications !== undefined) {
    const specs = sanitizeSpecifications(body.specifications, errors);
    if (specs) updates.specifications = specs;
  }

  if (body.colors !== undefined) {
    const colors = sanitizeStringArray(body.colors, "Colors", 20, 60, errors, "colors");
    if (colors) updates.colors = colors;
  }

  if (body.tags !== undefined) {
    const tags = sanitizeStringArray(body.tags, "Tags", 25, 40, errors, "tags");
    if (tags) updates.tags = tags.map((t) => t.toLowerCase());
  }

  if (body.features !== undefined) {
    const features = sanitizeStringArray(
      body.features,
      "Features",
      20,
      140,
      errors,
      "features"
    );
    if (features) updates.features = features;
  }

  if (body.badge !== undefined) {
    if (body.badge === null || body.badge === "") {
      updates.badge = null;
    } else {
      const b = sanitizeString(body.badge);
      if (b.length > 40) {
        errors.badge = "Badge cannot exceed 40 characters.";
      } else {
        updates.badge = b || null;
      }
    }
  }

  if (body.badgeVariant !== undefined) {
    if (body.badgeVariant === null || body.badgeVariant === "") {
      updates.badgeVariant = null;
    } else {
      const bv = sanitizeString(body.badgeVariant) as ValidBadgeVariant;
      if (!ALLOWED_BADGE_VARIANTS.includes(bv)) {
        errors.badgeVariant =
          "Badge variant must be one of: new, sample, coming-soon, bestseller.";
      } else {
        updates.badgeVariant = bv;
      }
    }
  }

  for (const [textKey, maxLen] of [
    ["material", 120],
    ["dimensions", 120],
    ["weight", 80],
    ["printingTechnology", 120],
    ["finish", 120],
    ["productionTime", 100],
  ] as const) {
    if (body[textKey] !== undefined) {
      const val = sanitizeString(body[textKey]);
      if (val.length > maxLen) {
        errors[textKey] = `${textKey} cannot exceed ${maxLen} characters.`;
      } else {
        updates[textKey] = val || undefined;
      }
    }
  }

  if (body.href !== undefined) {
    const cleanHref = sanitizeString(body.href);
    if (!RELATIVE_HREF_PATTERN.test(cleanHref)) {
      errors.href = "Href must be a safe internal /shop/... or /custom/... path.";
    } else {
      updates.href = cleanHref;
    }
  }

  if (Object.keys(errors).length === 0 && Object.keys(updates).length === 0) {
    errors.form = "At least one updatable field must be provided.";
  }

  const firstError = Object.values(errors)[0];
  if (firstError) {
    return { success: false, firstError, errors };
  }

  return { success: true, data: updates, errors: {} };
}
