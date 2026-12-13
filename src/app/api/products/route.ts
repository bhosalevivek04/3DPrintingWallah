import { NextRequest, NextResponse } from "next/server";
import {
  RepositoryError,
  getServerProductRepository,
  prismaProductRepository,
  shouldUseMockData,
} from "@/lib/repositories";
import type {
  ProductFilterParams,
  ProductSortOption,
} from "@/services/product-service";
import type { ProductAvailability, ProductCategory } from "@/types/product";

const ALLOWED_SORTS = new Set<ProductSortOption>([
  "featured",
  "newest",
  "price-low",
  "price-high",
  "name-asc",
  "stock-low",
  "stock-high",
  "availability",
]);

const ALLOWED_AVAILABILITIES = new Set<ProductAvailability>([
  "in_stock",
  "low_stock",
  "out_of_stock",
  "made_to_order",
]);

const IDENTIFIER_PATTERN = /^[a-zA-Z0-9_-]{1,100}$/;

function parsePositiveInt(raw: string | null, name: string, max: number): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new RepositoryError(
      `Invalid "${name}" parameter. Expected an integer between 1 and ${max}.`,
      "VALIDATION_ERROR"
    );
  }
  return parsed;
}

function parseNonNegativeNumber(raw: string | null, name: string): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new RepositoryError(
      `Invalid "${name}" parameter. Expected a non-negative number.`,
      "VALIDATION_ERROR"
    );
  }
  return parsed;
}

function mapErrorResponse(error: unknown) {
  if (error instanceof RepositoryError) {
    const status =
      error.code === "VALIDATION_ERROR"
        ? 400
        : error.code === "NOT_FOUND"
        ? 404
        : error.code === "DATABASE_UNAVAILABLE"
        ? 503
        : 500;
    return NextResponse.json(
      { success: false, error: error.message, code: error.code },
      { status }
    );
  }

  console.error("[API /api/products] Unexpected failure");
  return NextResponse.json(
    { success: false, error: "Unable to retrieve products." },
    { status: 500 }
  );
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const useMock = shouldUseMockData();
    const source = useMock ? "mock" : "database";

    // 1. Targeted batch lookup via ?ids=slug1,slug2
    const idsParam = searchParams.get("ids");
    if (idsParam !== null && idsParam.trim() !== "") {
      const requestedIds = idsParam
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);

      if (requestedIds.length > 25) {
        throw new RepositoryError(
          'Too many "ids" requested. Maximum is 25.',
          "VALIDATION_ERROR"
        );
      }
      for (const id of requestedIds) {
        if (!IDENTIFIER_PATTERN.test(id)) {
          throw new RepositoryError(
            "Invalid product identifier in \"ids\" parameter.",
            "VALIDATION_ERROR"
          );
        }
      }

      if (!useMock) {
        const products = await prismaProductRepository.getProductsByIds(requestedIds);
        return NextResponse.json(
          {
            success: true,
            products,
            total: products.length,
            page: 1,
            pageSize: products.length || 1,
            totalPages: 1,
            source,
          },
          { status: 200 }
        );
      }

      const repo = getServerProductRepository();
      const all = await repo.getAllProducts();
      const idSet = new Set(requestedIds.map((v) => v.toLowerCase()));
      const matched = all.filter(
        (p) => idSet.has(p.id.toLowerCase()) || idSet.has(p.slug.toLowerCase())
      );
      return NextResponse.json(
        {
          success: true,
          products: matched,
          total: matched.length,
          page: 1,
          pageSize: matched.length || 1,
          totalPages: 1,
          source,
        },
        { status: 200 }
      );
    }

    // 2. Parse & validate filter/sort/pagination params
    const page = parsePositiveInt(searchParams.get("page"), "page", 1000) ?? 1;
    const rawPageSize = searchParams.get("pageSize") ?? searchParams.get("limit");
    const pageSize = parsePositiveInt(rawPageSize, "pageSize", 100) ?? 24;

    const query = searchParams.get("q")?.trim();
    if (query && query.length > 100) {
      throw new RepositoryError(
        'Search query "q" cannot exceed 100 characters.',
        "VALIDATION_ERROR"
      );
    }

    const categoryRaw = searchParams.get("category")?.trim();
    if (categoryRaw && categoryRaw.length > 64) {
      throw new RepositoryError(
        'Invalid "category" parameter length.',
        "VALIDATION_ERROR"
      );
    }

    const availabilityRaw = searchParams.get("availability")?.trim();
    if (
      availabilityRaw &&
      !ALLOWED_AVAILABILITIES.has(availabilityRaw as ProductAvailability)
    ) {
      throw new RepositoryError(
        'Invalid "availability" filter value.',
        "VALIDATION_ERROR"
      );
    }

    const sortRaw = searchParams.get("sort")?.trim() || "featured";
    if (!ALLOWED_SORTS.has(sortRaw as ProductSortOption)) {
      throw new RepositoryError('Invalid "sort" option.', "VALIDATION_ERROR");
    }

    const minPrice = parseNonNegativeNumber(searchParams.get("minPrice"), "minPrice");
    const maxPrice = parseNonNegativeNumber(searchParams.get("maxPrice"), "maxPrice");
    if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
      throw new RepositoryError(
        '"minPrice" cannot be greater than "maxPrice".',
        "VALIDATION_ERROR"
      );
    }

    const material = searchParams.get("material")?.trim();
    if (material && material.length > 64) {
      throw new RepositoryError('Invalid "material" filter length.', "VALIDATION_ERROR");
    }

    const featuredRaw = searchParams.get("featured");
    const bestsellerRaw = searchParams.get("bestseller");

    const filters: ProductFilterParams = {
      query: query || undefined,
      category: (categoryRaw as ProductCategory) || undefined,
      availability: (availabilityRaw as ProductAvailability) || undefined,
      minPrice,
      maxPrice,
      material: material || undefined,
      featuredOnly: featuredRaw === "true" ? true : undefined,
      bestsellerOnly: bestsellerRaw === "true" ? true : undefined,
    };

    const hasFilters = Boolean(
      filters.query ||
        (filters.category && filters.category !== "All Products") ||
        filters.availability ||
        filters.minPrice !== undefined ||
        filters.maxPrice !== undefined ||
        filters.material ||
        filters.featuredOnly ||
        filters.bestsellerOnly
    );

    if (!useMock) {
      if (!hasFilters && sortRaw === "featured") {
        const result = await prismaProductRepository.listProducts({
          page,
          pageSize,
          includeUnavailable: true,
        });
        return NextResponse.json(
          { success: true, ...result, source },
          {
            status: 200,
            headers: {
              "Cache-Control": "public, max-age=15, stale-while-revalidate=30",
            },
          }
        );
      }

      const result = await prismaProductRepository.searchAndFilter(
        filters,
        sortRaw as ProductSortOption,
        { page, pageSize }
      );
      return NextResponse.json(
        {
          success: true,
          products: result.products,
          total: result.total,
          page,
          pageSize,
          totalPages: Math.max(1, Math.ceil(result.total / pageSize)),
          source,
        },
        {
          status: 200,
          headers: {
            "Cache-Control": "public, max-age=15, stale-while-revalidate=30",
          },
        }
      );
    }

    // Mock fallback path (only when USE_MOCK_DATA="true" or DATABASE_URL absent)
    const mockRepo = getServerProductRepository();
    const { products: allFiltered, total } = await mockRepo.searchAndFilter(
      filters,
      sortRaw as ProductSortOption
    );
    const start = (page - 1) * pageSize;
    const paged = allFiltered.slice(start, start + pageSize);

    return NextResponse.json(
      {
        success: true,
        products: paged,
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        source,
      },
      { status: 200 }
    );
  } catch (error) {
    return mapErrorResponse(error);
  }
}
