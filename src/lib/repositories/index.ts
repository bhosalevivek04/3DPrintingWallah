import { productService as mockProductService } from "@/services/product-service";
import { categoryService as mockCategoryService } from "@/services/category-service";
import { assertServerContext, RepositoryError } from "./mappers";
import { resolvePersistenceMode, PersistenceConfigurationError } from "./persistence-policy.js";
import { prismaProductRepository, type ProductReader } from "./product-repository";
import { prismaCategoryRepository, type CategoryReader } from "./category-repository";

export {
  RepositoryError,
  type RepositoryErrorCode,
} from "./mappers";
export {
  PrismaProductRepository,
  prismaProductRepository,
  type PaginatedProductsResult,
  type ProductListOptions,
} from "./product-repository";
export {
  PrismaCategoryRepository,
  prismaCategoryRepository,
  type PaginatedCategoriesResult,
  type CategoryListOptions,
} from "./category-repository";
export {
  PrismaOrderRepository,
  prismaOrderRepository,
  type AdminOrderListOptions,
  type AdminOrderListResult,
  type AdminOrderListSummary,
  type AdminOrderSortOption,
  type CreateOrderResult,
  type CreateOrderOptions,
  type PublicOrderTrackingRecord,
} from "./order-repository";
export {
  PrismaCustomPrintRepository,
  prismaCustomPrintRepository,
  type CreateCustomPrintResult,
  type CreateCustomPrintOptions,
  type PublicCustomPrintTrackingRecord,
} from "./custom-print-repository";
export {
  PrismaEnquiryRepository,
  prismaEnquiryRepository,
  type CreateEnquiryResult,
  type CreateEnquiryOptions,
} from "./enquiry-repository";
export {
  PrismaAdminAuthRepository,
  prismaAdminAuthRepository,
  MAX_FAILED_LOGIN_ATTEMPTS,
  ACCOUNT_LOCKOUT_DURATION_MS,
  type SafeAdminAccount,
  type AdminAuthCredentialsRecord,
  type PersistentAdminSessionRecord,
  type PersistentSessionLookupResult,
  type FailedAttemptOutcome,
  type AdminAuthStore,
} from "./admin-auth-repository";
export {
  PrismaAuditRepository,
  prismaAuditRepository,
  type AdminAuditAction,
  type AuditEntityType,
  type RecordAdminAuditInput,
  type AdminAuditStore,
} from "./audit-repository";

/** Selects an explicitly configured persistence mode; production always requires Neon. */
export function shouldUseMockData(): boolean {
  assertServerContext();
  try {
    return resolvePersistenceMode(process.env) === "mock";
  } catch (error) {
    const message =
      error instanceof PersistenceConfigurationError
        ? error.message
        : "Persistence configuration is invalid.";
    throw new RepositoryError(message, "DATABASE_UNAVAILABLE");
  }
}

/**
 * Returns the server-side product repository (Neon PostgreSQL by default when configured).
 */
export function getServerProductRepository(): ProductReader {
  assertServerContext();
  if (shouldUseMockData()) {
    return mockProductService;
  }
  return prismaProductRepository;
}

/**
 * Returns the server-side category repository (Neon PostgreSQL by default when configured).
 */
export function getServerCategoryRepository(): CategoryReader {
  assertServerContext();
  if (shouldUseMockData()) {
    return mockCategoryService;
  }
  return prismaCategoryRepository;
}
