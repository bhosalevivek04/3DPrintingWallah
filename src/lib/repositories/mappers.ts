import {
  Prisma,
  ProductAvailability as PrismaProductAvailability,
  BadgeVariant as PrismaBadgeVariant,
} from "@prisma/client";
import {
  Product,
  ProductAvailability,
  ProductCategory,
  ProductSpecification,
} from "@/types/product";
import { AdminCategory } from "@/types/admin";

/**
 * Prisma payload shapes used across product and category repositories.
 */
export type PrismaProductWithRelations = Prisma.ProductGetPayload<{
  include: {
    category: true;
    images: true;
    specifications: true;
  };
}>;

export type PrismaCategoryWithCount = Prisma.CategoryGetPayload<{
  include: {
    _count: {
      select: { products: true };
    };
  };
}>;

export type RepositoryErrorCode =
  | "SERVER_ONLY_VIOLATION"
  | "DATABASE_UNAVAILABLE"
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CONSTRAINT_VIOLATION"
  | "QUERY_FAILED";

/**
 * Sanitized error type for repository consumers.
 * Never embeds connection strings, credentials, or raw database stack details.
 */
export class RepositoryError extends Error {
  public readonly code: RepositoryErrorCode;

  constructor(message: string, code: RepositoryErrorCode) {
    super(message);
    this.name = "RepositoryError";
    this.code = code;
  }
}

/**
 * Enforces that database repositories execute exclusively on the server.
 */
export function assertServerContext(): void {
  if (typeof window !== "undefined") {
    throw new RepositoryError(
      "Database repositories cannot be executed in a browser environment.",
      "SERVER_ONLY_VIOLATION"
    );
  }
}

/**
 * Redacts potential credentials in URI strings before logging.
 */
export function redactDatabaseSecrets(raw: string): string {
  return raw.replace(/:\/\/([^:]+):([^@]+)@/g, "://$1:***@");
}

/**
 * Translates raw Prisma/Neon failures into safe RepositoryError instances.
 */
export function throwSanitizedRepositoryError(error: unknown, operation: string): never {
  if (error instanceof RepositoryError) {
    throw error;
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      throw new RepositoryError(
        `A record with the same unique identifier already exists (${operation}).`,
        "CONFLICT"
      );
    }
    if (error.code === "P2003") {
      throw new RepositoryError(
        `Operation blocked by existing related records (${operation}).`,
        "CONSTRAINT_VIOLATION"
      );
    }
    if (error.code === "P2025") {
      throw new RepositoryError(`Requested record was not found (${operation}).`, "NOT_FOUND");
    }
    console.error(`[Repository] Prisma known error ${error.code} during ${operation}.`);
    throw new RepositoryError(
      `Database operation failed during ${operation}.`,
      "QUERY_FAILED"
    );
  }

  if (error instanceof Prisma.PrismaClientValidationError) {
    console.error(`[Repository] Validation error during ${operation}.`);
    throw new RepositoryError(
      `Invalid query parameters provided for ${operation}.`,
      "VALIDATION_ERROR"
    );
  }

  const rawMsg = error instanceof Error ? error.message : "Unknown database error";
  console.error(`[Repository] Failure during ${operation}: ${redactDatabaseSecrets(rawMsg)}`);
  throw new RepositoryError(
    `Unable to complete database operation (${operation}).`,
    "QUERY_FAILED"
  );
}

/**
 * Normalizes pagination arguments with deterministic bounds.
 */
export function normalizePagination(
  page?: number,
  pageSize?: number,
  defaultPageSize = 24,
  maxPageSize = 100
): { page: number; pageSize: number; skip: number; take: number } {
  const safePage = typeof page === "number" && Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const rawSize =
    typeof pageSize === "number" && Number.isFinite(pageSize) && pageSize >= 1
      ? Math.floor(pageSize)
      : defaultPageSize;
  const safeSize = Math.min(rawSize, maxPageSize);
  return {
    page: safePage,
    pageSize: safeSize,
    skip: (safePage - 1) * safeSize,
    take: safeSize,
  };
}

const VALID_PRODUCT_CATEGORIES: ReadonlySet<ProductCategory> = new Set([
  "All Products",
  "Collectibles",
  "Anime Figures",
  "Miniatures",
  "Home Decor",
  "Desk Accessories",
  "Planters",
  "Gaming",
  "Custom Creations",
]);

/**
 * Maps relational Category name (+ optional subcategory) back to the storefront ProductCategory union.
 * Preserves "Anime Figures" classification for items stored under Collectibles > Anime Figures.
 */
export function mapCategoryToProductCategory(
  categoryName: string,
  subcategory?: string | null
): ProductCategory {
  if (subcategory && VALID_PRODUCT_CATEGORIES.has(subcategory as ProductCategory)) {
    return subcategory as ProductCategory;
  }
  if (VALID_PRODUCT_CATEGORIES.has(categoryName as ProductCategory)) {
    return categoryName as ProductCategory;
  }
  return "Custom Creations";
}

/**
 * Converts Prisma Decimal | number | null | undefined to a plain JS number or null.
 */
export function decimalToNumberOrNull(
  value: Prisma.Decimal | number | null | undefined
): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value.toString());
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Converts Prisma Decimal | number to a finite JS number with a fallback.
 */
export function decimalToNumber(
  value: Prisma.Decimal | number | null | undefined,
  fallback = 0
): number {
  const converted = decimalToNumberOrNull(value);
  return converted !== null ? converted : fallback;
}

export function mapPrismaAvailabilityToDomain(
  availability: PrismaProductAvailability
): ProductAvailability {
  switch (availability) {
    case PrismaProductAvailability.IN_STOCK:
      return "in_stock";
    case PrismaProductAvailability.LOW_STOCK:
      return "low_stock";
    case PrismaProductAvailability.OUT_OF_STOCK:
      return "out_of_stock";
    case PrismaProductAvailability.MADE_TO_ORDER:
      return "made_to_order";
  }
}

export function mapDomainAvailabilityToPrisma(
  availability?: ProductAvailability
): PrismaProductAvailability {
  switch (availability) {
    case "low_stock":
      return PrismaProductAvailability.LOW_STOCK;
    case "out_of_stock":
    case "Out of Stock":
      return PrismaProductAvailability.OUT_OF_STOCK;
    case "made_to_order":
    case "Made to Order":
      return PrismaProductAvailability.MADE_TO_ORDER;
    case "in_stock":
    case "Ready to Order":
    default:
      return PrismaProductAvailability.IN_STOCK;
  }
}

export function mapPrismaBadgeVariantToDomain(
  variant: PrismaBadgeVariant | null
): Product["badgeVariant"] {
  if (!variant) return undefined;
  switch (variant) {
    case PrismaBadgeVariant.NEW:
      return "new";
    case PrismaBadgeVariant.SAMPLE:
      return "sample";
    case PrismaBadgeVariant.COMING_SOON:
      return "coming-soon";
    case PrismaBadgeVariant.BESTSELLER:
      return "bestseller";
  }
}

export function mapDomainBadgeVariantToPrisma(
  variant?: Product["badgeVariant"] | null
): PrismaBadgeVariant | null {
  if (!variant) return null;
  switch (variant) {
    case "new":
      return PrismaBadgeVariant.NEW;
    case "sample":
      return PrismaBadgeVariant.SAMPLE;
    case "coming-soon":
      return PrismaBadgeVariant.COMING_SOON;
    case "bestseller":
      return PrismaBadgeVariant.BESTSELLER;
    default:
      return null;
  }
}

/**
 * Maps a relational Prisma Product (with category, images, specifications)
 * into the existing serializable storefront/admin Product contract.
 */
export function mapPrismaProductToDomain(row: PrismaProductWithRelations): Product {
  const sortedImages = [...row.images]
    .sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id))
    .map((img) => img.url);

  const mappedSpecs: ProductSpecification[] = row.specifications.map((spec) => ({
    label: spec.label,
    value: spec.value,
  }));

  // Preserve nullable pricing for quote-based products; never coerce null -> 0.
  const price = row.isQuoteBased ? null : decimalToNumberOrNull(row.price);
  const originalPrice = decimalToNumberOrNull(row.originalPrice);

  return {
    id: row.id,
    sku: row.sku,
    slug: row.slug,
    name: row.name,
    category: mapCategoryToProductCategory(row.category.name, row.subcategory),
    categoryLabel: row.categoryLabel ?? undefined,
    subcategory: row.subcategory ?? undefined,
    tagline: row.tagline,
    description: row.description,
    shortDescription: row.shortDescription,
    price,
    originalPrice: originalPrice ?? undefined,
    priceDisplay: row.priceDisplay,
    availability: mapPrismaAvailabilityToDomain(row.availability),
    available: row.available,
    stockQuantity: row.stockQuantity,
    lowStockThreshold: row.lowStockThreshold,
    trackInventory: row.trackInventory,
    allowBackorders: row.allowBackorders,
    featured: row.featured,
    bestseller: row.bestseller,
    newArrival: row.newArrival,
    isQuoteBased: row.isQuoteBased,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    images: sortedImages,
    imageAlt: row.imageAlt,
    badge: row.badge ?? undefined,
    badgeVariant: mapPrismaBadgeVariantToDomain(row.badgeVariant),
    rating: decimalToNumber(row.rating, 5.0),
    reviewCount: row.reviewCount,
    material: row.material ?? undefined,
    dimensions: row.dimensions ?? undefined,
    weight: row.weight ?? undefined,
    printingTechnology: row.printingTechnology ?? undefined,
    finish: row.finish ?? undefined,
    colors: [...row.colors],
    tags: [...row.tags],
    features: [...row.features],
    specifications: mappedSpecs,
    productionTime: row.productionTime ?? undefined,
    href: row.href,
  };
}

/**
 * Maps a Prisma Category (with product count aggregation) into AdminCategory.
 */
export function mapPrismaCategoryToDomain(row: PrismaCategoryWithCount): AdminCategory {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    image: row.image,
    displayOrder: row.displayOrder,
    isActive: row.isActive,
    subcategories: [...row.subcategories],
    productCount: row._count.products,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

/**
 * Normalizes a category name or label into a slug candidate for lookup.
 */
export function toSlug(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
