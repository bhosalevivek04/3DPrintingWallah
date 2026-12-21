import { Prisma, PrismaClient } from "@prisma/client";
import { getPrismaClient } from "@/lib/db/prisma";
import { AdminCategory } from "@/types/admin";
import type { ICategoryService } from "@/services/category-service";
import {
  RepositoryError,
  assertServerContext,
  mapPrismaCategoryToDomain,
  normalizePagination,
  throwSanitizedRepositoryError,
  toSlug,
} from "./mappers";

export type CategoryReader = Pick<ICategoryService, "getAllCategories" | "getCategoryById">;

const CATEGORY_INCLUDE = {
  _count: {
    select: { products: true },
  },
} satisfies Prisma.CategoryInclude;

const CATEGORY_DETERMINISTIC_ORDER: Prisma.CategoryOrderByWithRelationInput[] = [
  { displayOrder: "asc" },
  { name: "asc" },
  { id: "asc" },
];

const MAX_CATEGORY_PAGE_SIZE = 100;

export interface PaginatedCategoriesResult {
  categories: AdminCategory[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface CategoryListOptions {
  page?: number;
  pageSize?: number;
  activeOnly?: boolean;
}

/**
 * Server-only Prisma category repository backed by Neon PostgreSQL.
 * Preserves the ICategoryService contract with deterministic ordering and safe error boundaries.
 */
export class PrismaCategoryRepository implements CategoryReader {
  private getClient(): PrismaClient {
    assertServerContext();
    const client = getPrismaClient();
    if (!client) {
      throw new RepositoryError(
        "Database connection is not configured for PrismaCategoryRepository.",
        "DATABASE_UNAVAILABLE"
      );
    }
    return client;
  }

  /**
   * Explicit paginated category query for API routes and storefront navigation.
   */
  async listCategories(
    options: CategoryListOptions = {}
  ): Promise<PaginatedCategoriesResult> {
    const client = this.getClient();
    const { page, pageSize, skip, take } = normalizePagination(
      options.page,
      options.pageSize,
      50,
      MAX_CATEGORY_PAGE_SIZE
    );
    const where: Prisma.CategoryWhereInput = options.activeOnly ? { isActive: true } : {};

    try {
      const [rows, total] = await Promise.all([
        client.category.findMany({
          where,
          include: CATEGORY_INCLUDE,
          orderBy: CATEGORY_DETERMINISTIC_ORDER,
          skip,
          take,
        }),
        client.category.count({ where }),
      ]);

      return {
        categories: rows.map(mapPrismaCategoryToDomain),
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      };
    } catch (error) {
      throwSanitizedRepositoryError(error, "listCategories");
    }
  }

  async getAllCategories(): Promise<AdminCategory[]> {
    const result = await this.listCategories({
      page: 1,
      pageSize: MAX_CATEGORY_PAGE_SIZE,
      activeOnly: false,
    });
    return result.categories;
  }

  async getCategoryById(id: string): Promise<AdminCategory | null> {
    const client = this.getClient();
    const trimmed = id.trim();
    if (!trimmed) return null;

    try {
      const row = await client.category.findUnique({
        where: { id: trimmed },
        include: CATEGORY_INCLUDE,
      });
      return row ? mapPrismaCategoryToDomain(row) : null;
    } catch (error) {
      throwSanitizedRepositoryError(error, "getCategoryById");
    }
  }

  async getCategoryBySlug(slug: string): Promise<AdminCategory | null> {
    const client = this.getClient();
    const normalized = toSlug(slug);
    if (!normalized) return null;

    try {
      const row = await client.category.findUnique({
        where: { slug: normalized },
        include: CATEGORY_INCLUDE,
      });
      return row ? mapPrismaCategoryToDomain(row) : null;
    } catch (error) {
      throwSanitizedRepositoryError(error, "getCategoryBySlug");
    }
  }
}

export const prismaCategoryRepository = new PrismaCategoryRepository();
