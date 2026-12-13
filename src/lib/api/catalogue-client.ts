import { Product } from "@/types/product";
import { AdminCategory } from "@/types/admin";

export interface ProductsApiResponse {
  success: boolean;
  products: Product[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  source?: "database" | "mock";
  error?: string;
}

export interface CategoriesApiResponse {
  success: boolean;
  categories: AdminCategory[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  source?: "database" | "mock";
  error?: string;
}

export interface FetchProductsQuery {
  ids?: string[];
  category?: string;
  q?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
}

export interface FetchCategoriesQuery {
  activeOnly?: boolean;
  page?: number;
  pageSize?: number;
}

/**
 * Client-safe HTTP helper for retrieving products from /api/products.
 * Never imports Prisma or server-only repositories.
 */
export async function fetchProductsFromApi(
  query: FetchProductsQuery = {},
  init?: RequestInit
): Promise<ProductsApiResponse> {
  const params = new URLSearchParams();
  if (query.ids && query.ids.length > 0) params.set("ids", query.ids.join(","));
  if (query.category) params.set("category", query.category);
  if (query.q) params.set("q", query.q);
  if (query.sort) params.set("sort", query.sort);
  if (query.page !== undefined) params.set("page", String(query.page));
  if (query.pageSize !== undefined) params.set("pageSize", String(query.pageSize));

  const qs = params.toString();
  const res = await fetch(qs ? `/api/products?${qs}` : "/api/products", {
    method: "GET",
    ...init,
  });

  const payload = (await res.json()) as ProductsApiResponse;
  if (!res.ok || !payload.success) {
    throw new Error(payload.error || "Failed to load products.");
  }
  return payload;
}

/**
 * Client-safe HTTP helper for retrieving categories from /api/categories.
 * Never imports Prisma or server-only repositories.
 */
export async function fetchCategoriesFromApi(
  query: FetchCategoriesQuery = {},
  init?: RequestInit
): Promise<CategoriesApiResponse> {
  const params = new URLSearchParams();
  if (query.activeOnly) params.set("activeOnly", "true");
  if (query.page !== undefined) params.set("page", String(query.page));
  if (query.pageSize !== undefined) params.set("pageSize", String(query.pageSize));

  const qs = params.toString();
  const res = await fetch(qs ? `/api/categories?${qs}` : "/api/categories", {
    method: "GET",
    ...init,
  });

  const payload = (await res.json()) as CategoriesApiResponse;
  if (!res.ok || !payload.success) {
    throw new Error(payload.error || "Failed to load categories.");
  }
  return payload;
}
