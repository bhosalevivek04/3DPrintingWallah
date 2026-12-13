import { Prisma, PrismaClient } from "@prisma/client";
import { getPrismaClient } from "@/lib/db/prisma";
import { Product, ProductCategory } from "@/types/product";
import type {
  IProductService,
  ProductFilterParams,
  ProductSortOption,
} from "@/services/product-service";
import { SHOP_CATEGORIES } from "@/data/products";
import {
  RepositoryError,
  assertServerContext,
  mapDomainAvailabilityToPrisma,
  mapPrismaProductToDomain,
  normalizePagination,
  throwSanitizedRepositoryError,
  toSlug,
} from "./mappers";

export type ProductReader = Pick<IProductService,
  | "getAllProducts"
  | "getProductBySlug"
  | "getProductById"
  | "getProductsByCategory"
  | "getFeaturedProducts"
  | "getBestSellers"
  | "getNewArrivals"
  | "getPopularCollectibles"
  | "getRelatedProducts"
  | "getCategoryCounts"
  | "searchAndFilter"
>;

const PRODUCT_INCLUDE = {
  category: true,
  images: {
    orderBy: [{ displayOrder: "asc" as const }, { id: "asc" as const }],
  },
  specifications: {
    orderBy: [{ id: "asc" as const }],
  },
} satisfies Prisma.ProductInclude;

const DEFAULT_DETERMINISTIC_ORDER: Prisma.ProductOrderByWithRelationInput[] = [
  { featured: "desc" },
  { createdAt: "asc" },
  { id: "asc" },
];

const MAX_CATALOGUE_PAGE_SIZE = 100;

export interface PaginatedProductsResult {
  products: Product[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ProductListOptions {
  page?: number;
  pageSize?: number;
  includeUnavailable?: boolean;
}

/**
 * Server-only Prisma repository backed by Neon PostgreSQL via @prisma/adapter-neon.
 * Preserves the IProductService contract without leaking Prisma types or credentials.
 */
export class PrismaProductRepository implements ProductReader {
  private getClient(): PrismaClient {
    assertServerContext();
    const client = getPrismaClient();
    if (!client) {
      throw new RepositoryError(
        "Database connection is not configured for PrismaProductRepository.",
        "DATABASE_UNAVAILABLE"
      );
    }
    return client;
  }

  /**
   * Builds a Prisma WHERE clause from storefront/admin filter parameters.
   */
  private buildWhereClause(params: ProductFilterParams): Prisma.ProductWhereInput {
    const andConditions: Prisma.ProductWhereInput[] = [];

    if (params.query && params.query.trim()) {
      const q = params.query.trim();
      andConditions.push({
        OR: [
          { name: { contains: q, mode: "insensitive" } },
          { slug: { contains: q, mode: "insensitive" } },
          { description: { contains: q, mode: "insensitive" } },
          { shortDescription: { contains: q, mode: "insensitive" } },
          { sku: { contains: q, mode: "insensitive" } },
          { category: { name: { contains: q, mode: "insensitive" } } },
          { tags: { has: q.toLowerCase() } },
        ],
      });
    }

    if (params.category && params.category !== "All Products") {
      if (params.category === "Anime Figures") {
        andConditions.push({
          OR: [
            { subcategory: { equals: "Anime Figures", mode: "insensitive" } },
            { category: { slug: "anime-figures" } },
          ],
        });
      } else {
        andConditions.push({
          AND: [
            {
              OR: [
                { category: { name: { equals: params.category, mode: "insensitive" } } },
                { category: { slug: toSlug(params.category) } },
              ],
            },
            {
              // Include rows where subcategory IS NULL (SQL NOT excludes NULLs unless explicit)
              OR: [
                { subcategory: null },
                { NOT: { subcategory: { equals: "Anime Figures", mode: "insensitive" } } },
              ],
            },
          ],
        });
      }
    }

    if (params.availability) {
      andConditions.push({
        availability: mapDomainAvailabilityToPrisma(params.availability),
      });
    }

    if (params.material && params.material.trim()) {
      andConditions.push({
        material: { contains: params.material.trim(), mode: "insensitive" },
      });
    }

    if (params.color && params.color.trim()) {
      andConditions.push({
        colors: { has: params.color.trim() },
      });
    }

    if (params.featuredOnly) {
      andConditions.push({ featured: true });
    }

    if (params.bestsellerOnly) {
      andConditions.push({ bestseller: true });
    }

    if (params.minPrice !== undefined || params.maxPrice !== undefined) {
      const priceFilter: Prisma.DecimalNullableFilter = { not: null };
      if (params.minPrice !== undefined) {
        priceFilter.gte = new Prisma.Decimal(params.minPrice);
      }
      if (params.maxPrice !== undefined) {
        priceFilter.lte = new Prisma.Decimal(params.maxPrice);
      }
      andConditions.push({ price: priceFilter });
    }

    if (params.status === "active") {
      andConditions.push({ available: true });
    } else if (params.status === "archived") {
      andConditions.push({ available: false });
    }

    return andConditions.length > 0 ? { AND: andConditions } : {};
  }

  private buildOrderBy(
    sort: ProductSortOption = "featured"
  ): Prisma.ProductOrderByWithRelationInput[] {
    switch (sort) {
      case "price-low":
        return [{ price: { sort: "asc", nulls: "last" } }, { id: "asc" }];
      case "price-high":
        return [{ price: { sort: "desc", nulls: "last" } }, { id: "asc" }];
      case "name-asc":
        return [{ name: "asc" }, { id: "asc" }];
      case "stock-low":
        return [{ stockQuantity: "asc" }, { id: "asc" }];
      case "stock-high":
        return [{ stockQuantity: "desc" }, { id: "asc" }];
      case "newest":
        return [{ createdAt: "desc" }, { id: "asc" }];
      case "availability":
        return [{ available: "desc" }, { stockQuantity: "desc" }, { id: "asc" }];
      case "featured":
      default:
        return DEFAULT_DETERMINISTIC_ORDER;
    }
  }

  /**
   * Explicit paginated listing helper for API routes and large catalogues.
   */
  async listProducts(options: ProductListOptions = {}): Promise<PaginatedProductsResult> {
    const client = this.getClient();
    const { page, pageSize, skip, take } = normalizePagination(
      options.page,
      options.pageSize,
      24,
      MAX_CATALOGUE_PAGE_SIZE
    );
    const where: Prisma.ProductWhereInput =
      options.includeUnavailable === false ? { available: true } : {};

    try {
      const [rows, total] = await Promise.all([
        client.product.findMany({
          where,
          include: PRODUCT_INCLUDE,
          orderBy: DEFAULT_DETERMINISTIC_ORDER,
          skip,
          take,
        }),
        client.product.count({ where }),
      ]);

      return {
        products: rows.map(mapPrismaProductToDomain),
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "listProducts");
    }
  }

  async getAllProducts(): Promise<Product[]> {
    const result = await this.listProducts({
      page: 1,
      pageSize: MAX_CATALOGUE_PAGE_SIZE,
      includeUnavailable: true,
    });
    return result.products;
  }

  async getProductBySlug(slug: string): Promise<Product | null> {
    const client = this.getClient();
    const normalized = slug.trim().toLowerCase();
    if (!normalized) return null;

    try {
      const row = await client.product.findUnique({
        where: { slug: normalized },
        include: PRODUCT_INCLUDE,
      });
      return row ? mapPrismaProductToDomain(row) : null;
    } catch (error) {
      throwSanitizedRepositoryError(error, "getProductBySlug");
    }
  }

  async getProductById(id: string): Promise<Product | null> {
    const client = this.getClient();
    const trimmed = id.trim();
    if (!trimmed) return null;

    try {
      const row = await client.product.findUnique({
        where: { id: trimmed },
        include: PRODUCT_INCLUDE,
      });
      return row ? mapPrismaProductToDomain(row) : null;
    } catch (error) {
      throwSanitizedRepositoryError(error, "getProductById");
    }
  }

  /**
   * Targeted batch lookup by product IDs or slugs (used by RecentlyViewed & cart sync).
   * Preserves caller-requested ordering where possible.
   */
  async getProductsByIds(ids: string[]): Promise<Product[]> {
    const client = this.getClient();
    const cleaned = Array.from(
      new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))
    ).slice(0, 25);

    if (cleaned.length === 0) return [];

    try {
      const rows = await client.product.findMany({
        where: {
          OR: [{ id: { in: cleaned } }, { slug: { in: cleaned.map((v) => v.toLowerCase()) } }],
        },
        include: PRODUCT_INCLUDE,
        orderBy: DEFAULT_DETERMINISTIC_ORDER,
        take: cleaned.length,
      });

      const mapped = rows.map(mapPrismaProductToDomain);
      const orderIndex = new Map(cleaned.map((val, idx) => [val.toLowerCase(), idx]));
      return mapped.sort((a, b) => {
        const idxA = orderIndex.get(a.id.toLowerCase()) ?? orderIndex.get(a.slug.toLowerCase()) ?? 999;
        const idxB = orderIndex.get(b.id.toLowerCase()) ?? orderIndex.get(b.slug.toLowerCase()) ?? 999;
        return idxA - idxB;
      });
    } catch (error) {
      throwSanitizedRepositoryError(error, "getProductsByIds");
    }
  }

  async getProductsByCategory(category: ProductCategory): Promise<Product[]> {
    const client = this.getClient();
    if (category === "All Products") {
      return this.getAllProducts();
    }

    try {
      const rows = await client.product.findMany({
        where: this.buildWhereClause({ category }),
        include: PRODUCT_INCLUDE,
        orderBy: DEFAULT_DETERMINISTIC_ORDER,
        take: MAX_CATALOGUE_PAGE_SIZE,
      });
      return rows.map(mapPrismaProductToDomain);
    } catch (error) {
      throwSanitizedRepositoryError(error, "getProductsByCategory");
    }
  }

  async getFeaturedProducts(limit = 6): Promise<Product[]> {
    const client = this.getClient();
    const safeLimit = Math.max(1, Math.min(Math.floor(limit), MAX_CATALOGUE_PAGE_SIZE));

    try {
      const rows = await client.product.findMany({
        where: {
          OR: [
            { featured: true },
            { badgeVariant: "BESTSELLER" },
            { rating: { gte: new Prisma.Decimal(4.8) } },
          ],
        },
        include: PRODUCT_INCLUDE,
        orderBy: DEFAULT_DETERMINISTIC_ORDER,
        take: safeLimit,
      });
      return rows.map(mapPrismaProductToDomain);
    } catch (error) {
      throwSanitizedRepositoryError(error, "getFeaturedProducts");
    }
  }

  async getBestSellers(limit = 6): Promise<Product[]> {
    const client = this.getClient();
    const safeLimit = Math.max(1, Math.min(Math.floor(limit), MAX_CATALOGUE_PAGE_SIZE));

    try {
      const rows = await client.product.findMany({
        where: {
          OR: [
            { bestseller: true },
            { badge: { equals: "Bestseller", mode: "insensitive" } },
            { reviewCount: { gt: 20 } },
          ],
        },
        include: PRODUCT_INCLUDE,
        orderBy: [{ bestseller: "desc" }, { reviewCount: "desc" }, { id: "asc" }],
        take: safeLimit,
      });
      return rows.map(mapPrismaProductToDomain);
    } catch (error) {
      throwSanitizedRepositoryError(error, "getBestSellers");
    }
  }

  async getNewArrivals(limit = 6): Promise<Product[]> {
    const client = this.getClient();
    const safeLimit = Math.max(1, Math.min(Math.floor(limit), MAX_CATALOGUE_PAGE_SIZE));

    try {
      const rows = await client.product.findMany({
        where: {
          OR: [
            { newArrival: true },
            { badgeVariant: "NEW" },
            { badge: { equals: "New", mode: "insensitive" } },
          ],
        },
        include: PRODUCT_INCLUDE,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: safeLimit,
      });

      if (rows.length > 0) {
        return rows.map(mapPrismaProductToDomain);
      }

      const fallbackRows = await client.product.findMany({
        include: PRODUCT_INCLUDE,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: safeLimit,
      });
      return fallbackRows.map(mapPrismaProductToDomain);
    } catch (error) {
      throwSanitizedRepositoryError(error, "getNewArrivals");
    }
  }

  async getPopularCollectibles(limit = 6): Promise<Product[]> {
    const client = this.getClient();
    const safeLimit = Math.max(1, Math.min(Math.floor(limit), MAX_CATALOGUE_PAGE_SIZE));

    try {
      const rows = await client.product.findMany({
        where: {
          category: {
            slug: { in: ["collectibles", "gaming", "miniatures"] },
          },
        },
        include: PRODUCT_INCLUDE,
        orderBy: [{ reviewCount: "desc" }, { id: "asc" }],
        take: safeLimit,
      });
      return rows.map(mapPrismaProductToDomain);
    } catch (error) {
      throwSanitizedRepositoryError(error, "getPopularCollectibles");
    }
  }

  async getRelatedProducts(currentProduct: Product, limit = 3): Promise<Product[]> {
    const client = this.getClient();
    const safeLimit = Math.max(1, Math.min(Math.floor(limit), 24));

    try {
      const candidates = await client.product.findMany({
        where: {
          id: { not: currentProduct.id },
          available: true,
        },
        include: PRODUCT_INCLUDE,
        orderBy: DEFAULT_DETERMINISTIC_ORDER,
        take: MAX_CATALOGUE_PAGE_SIZE,
      });

      return candidates
        .map(mapPrismaProductToDomain)
        .sort((a, b) => {
          const aCat = a.category === currentProduct.category ? 2 : 0;
          const bCat = b.category === currentProduct.category ? 2 : 0;
          const aTags = a.tags.filter((t) => currentProduct.tags.includes(t)).length;
          const bTags = b.tags.filter((t) => currentProduct.tags.includes(t)).length;
          const scoreDiff = bCat + bTags - (aCat + aTags);
          return scoreDiff !== 0 ? scoreDiff : a.id.localeCompare(b.id);
        })
        .slice(0, safeLimit);
    } catch (error) {
      throwSanitizedRepositoryError(error, "getRelatedProducts");
    }
  }

  async getCategoryCounts(): Promise<Record<ProductCategory, number>> {
    const products = await this.getAllProducts();
    const counts: Record<string, number> = {
      "All Products": products.length,
    };

    for (const category of SHOP_CATEGORIES) {
      if (category !== "All Products") {
        counts[category] = products.filter((p) => p.category === category).length;
      }
    }

    return counts as Record<ProductCategory, number>;
  }

  async searchAndFilter(
    params: ProductFilterParams,
    sort: ProductSortOption = "featured",
    pagination?: { page?: number; pageSize?: number }
  ): Promise<{ products: Product[]; total: number }> {
    const client = this.getClient();
    const where = this.buildWhereClause(params);
    const orderBy = this.buildOrderBy(sort);
    const { skip, take } = normalizePagination(
      pagination?.page,
      pagination?.pageSize,
      MAX_CATALOGUE_PAGE_SIZE,
      MAX_CATALOGUE_PAGE_SIZE
    );

    try {
      const [rows, total] = await Promise.all([
        client.product.findMany({
          where,
          include: PRODUCT_INCLUDE,
          orderBy,
          skip,
          take,
        }),
        client.product.count({ where }),
      ]);

      return {
        products: rows.map(mapPrismaProductToDomain),
        total,
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "searchAndFilter");
    }
  }
}

export const prismaProductRepository = new PrismaProductRepository();
