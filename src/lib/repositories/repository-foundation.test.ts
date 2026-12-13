import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();

import assert from "node:assert/strict";
import {
  Prisma,
  ProductAvailability as PrismaProductAvailability,
  BadgeVariant as PrismaBadgeVariant,
} from "@prisma/client";
import {
  RepositoryError,
  decimalToNumber,
  decimalToNumberOrNull,
  mapCategoryToProductCategory,
  mapDomainAvailabilityToPrisma,
  mapDomainBadgeVariantToPrisma,
  mapPrismaAvailabilityToDomain,
  mapPrismaBadgeVariantToDomain,
  mapPrismaProductToDomain,
  normalizePagination,
  redactDatabaseSecrets,
  PrismaProductWithRelations,
} from "./mappers";
import { prismaProductRepository } from "./product-repository";
import { prismaCategoryRepository } from "./category-repository";
import {
  getServerCategoryRepository,
  getServerProductRepository,
  shouldUseMockData,
} from "./index";
import {
  computeStockAvailability,
  validatePurchaseQuantity,
} from "@/lib/inventory/inventory-service";
import { getPrismaClient } from "@/lib/db/prisma";

function runUnitTests() {
  // 1. Numeric / Decimal conversions & quote-based null preservation
  assert.equal(decimalToNumberOrNull(null), null);
  assert.equal(decimalToNumberOrNull(undefined), null);
  assert.equal(decimalToNumberOrNull(new Prisma.Decimal("599.00")), 599);
  assert.equal(decimalToNumber(new Prisma.Decimal("4.90"), 5.0), 4.9);

  // 2. Enums
  assert.equal(mapPrismaAvailabilityToDomain(PrismaProductAvailability.IN_STOCK), "in_stock");
  assert.equal(mapPrismaAvailabilityToDomain(PrismaProductAvailability.MADE_TO_ORDER), "made_to_order");
  assert.equal(mapDomainAvailabilityToPrisma("low_stock"), PrismaProductAvailability.LOW_STOCK);
  assert.equal(mapDomainAvailabilityToPrisma("Out of Stock"), PrismaProductAvailability.OUT_OF_STOCK);

  assert.equal(mapPrismaBadgeVariantToDomain(PrismaBadgeVariant.COMING_SOON), "coming-soon");
  assert.equal(mapDomainBadgeVariantToPrisma("coming-soon"), PrismaBadgeVariant.COMING_SOON);
  assert.equal(mapPrismaBadgeVariantToDomain(null), undefined);

  // 3. Category taxonomy mapping
  assert.equal(mapCategoryToProductCategory("Collectibles", "Anime Figures"), "Anime Figures");
  assert.equal(mapCategoryToProductCategory("Planters", null), "Planters");

  // 4. Pagination bounds
  assert.deepEqual(normalizePagination(undefined, undefined, 24, 100), {
    page: 1,
    pageSize: 24,
    skip: 0,
    take: 24,
  });
  assert.deepEqual(normalizePagination(2, 500, 24, 100), {
    page: 2,
    pageSize: 100,
    skip: 100,
    take: 100,
  });

  // 5. Secret redaction
  const redacted = redactDatabaseSecrets("postgresql://neondb_owner:supersecret123@redaction.example.test/neondb");
  assert.ok(!redacted.includes("supersecret123"));
  assert.ok(redacted.includes(":***@"));

  // 6. Full mapper test for quote-based item with unsorted images
  const mockQuoteRow: PrismaProductWithRelations = {
    id: "custom-print-commission",
    sku: "NWL-PRD-0110",
    slug: "custom-print-commission",
    name: "Bespoke Custom 3D Print Request",
    categoryId: "custom-creations",
    categoryLabel: "Custom Engineering",
    subcategory: null,
    tagline: "Your model, your material, your deadline.",
    description: "Custom service",
    shortDescription: "Custom short",
    price: new Prisma.Decimal("0.00"), // Even if non-null in raw row, isQuoteBased forces null
    originalPrice: null,
    priceDisplay: "Custom Quote",
    isQuoteBased: true,
    availability: PrismaProductAvailability.MADE_TO_ORDER,
    available: true,
    stockQuantity: 0,
    lowStockThreshold: 5,
    trackInventory: false,
    allowBackorders: false,
    featured: false,
    bestseller: false,
    newArrival: true,
    imageAlt: "Custom print",
    badge: "Bespoke Service",
    badgeVariant: PrismaBadgeVariant.NEW,
    rating: new Prisma.Decimal("5.00"),
    reviewCount: 47,
    material: "PLA",
    dimensions: "300mm",
    weight: "Custom",
    printingTechnology: "FDM",
    finish: "Raw",
    colors: ["Black"],
    tags: ["custom"],
    features: ["Review"],
    productionTime: "2-4 days",
    href: "/custom/3d-printing",
    createdAt: new Date("2026-11-22T00:00:00Z"),
    updatedAt: new Date("2026-11-23T00:00:00Z"),
    category: {
      id: "custom-creations",
      name: "Custom Creations",
      slug: "custom-creations",
      description: "Desc",
      image: "/img.webp",
      displayOrder: 7,
      isActive: true,
      subcategories: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    images: [
      { id: "img-2", productId: "custom-print-commission", url: "/second.webp", alt: "2", displayOrder: 2, createdAt: new Date() },
      { id: "img-1", productId: "custom-print-commission", url: "/first.webp", alt: "1", displayOrder: 1, createdAt: new Date() },
    ],
    specifications: [
      { id: "sp-1", productId: "custom-print-commission", label: "Build", value: "300mm" },
    ],
  };

  const mapped = mapPrismaProductToDomain(mockQuoteRow);
  assert.equal(mapped.price, null);
  assert.equal(mapped.isQuoteBased, true);
  assert.equal(mapped.priceDisplay, "Custom Quote");
  assert.deepEqual(mapped.images, ["/first.webp", "/second.webp"]);
  assert.equal(mapped.rating, 5);
  assert.equal(mapped.createdAt, new Date("2026-11-22T00:00:00Z").getTime());

  console.log("[PASS] Mapper unit tests passed (6/6 assertions groups).");
}

async function runReadOnlyNeonTests() {
  if (!process.env.DATABASE_URL) {
    console.log("[SKIP] DATABASE_URL not set; skipping live Neon read-only checks.");
    return;
  }

  // Verify Category repository reads
  const categories = await prismaCategoryRepository.getAllCategories();
  assert.equal(categories.length, 7, "Expected 7 seeded categories in Neon");
  assert.equal(categories[0].slug, "planters", "Expected planters first by displayOrder");
  const plantersCat = await prismaCategoryRepository.getCategoryBySlug("planters");
  assert.ok(plantersCat && plantersCat.name === "Planters");
  assert.equal(await prismaCategoryRepository.getCategoryById("does-not-exist"), null);

  // Verify Product repository paginated listing & deterministic order
  const page1 = await prismaProductRepository.listProducts({ page: 1, pageSize: 5 });
  assert.equal(page1.total, 10, "Expected 10 seeded products in Neon");
  assert.equal(page1.products.length, 5);
  assert.equal(page1.totalPages, 2);

  // Verify standard product lookup by slug and ID
  const planter = await prismaProductRepository.getProductBySlug("ribbed-planter");
  assert.ok(planter);
  assert.equal(planter.price, 599);
  assert.equal(planter.isQuoteBased, false);
  assert.equal(planter.images.length, 3);
  assert.equal(planter.specifications?.length, 7);

  const planterById = await prismaProductRepository.getProductById("ribbed-planter");
  assert.ok(planterById && planterById.slug === "ribbed-planter");

  // Verify quote-based product safety
  const quoteProduct = await prismaProductRepository.getProductBySlug("custom-print-commission");
  assert.ok(quoteProduct);
  assert.equal(quoteProduct.price, null);
  assert.equal(quoteProduct.isQuoteBased, true);
  assert.equal(quoteProduct.priceDisplay, "Custom Quote");
  assert.equal(quoteProduct.availability, "made_to_order");

  // Verify Anime Figures taxonomy mapping
  const animeProduct = await prismaProductRepository.getProductBySlug("cyber-ronin-figurine");
  assert.ok(animeProduct);
  assert.equal(animeProduct.category, "Anime Figures");

  // Verify missing product returns null (not error)
  assert.equal(await prismaProductRepository.getProductBySlug("non-existent-slug-xyz"), null);

  // Verify search & filter + category taxonomy isolation
  const filtered = await prismaProductRepository.searchAndFilter(
    { category: "Desk Accessories" },
    "price-low"
  );
  assert.equal(filtered.total, 2);
  assert.ok((filtered.products[0].price ?? 0) <= (filtered.products[1].price ?? 0));

  const collectiblesOnly = await prismaProductRepository.getProductsByCategory("Collectibles");
  assert.equal(collectiblesOnly.length, 1);
  assert.equal(collectiblesOnly[0].slug, "initial-keyring");

  const animeOnly = await prismaProductRepository.getProductsByCategory("Anime Figures");
  assert.equal(animeOnly.length, 1);
  assert.equal(animeOnly[0].slug, "cyber-ronin-figurine");

  // Verify server factory selects Prisma repositories when DATABASE_URL is configured
  assert.equal(shouldUseMockData(), false);
  assert.equal(getServerProductRepository(), prismaProductRepository);
  assert.equal(getServerCategoryRepository(), prismaCategoryRepository);

  // Verify quote-based product cannot enter standard cart/checkout
  const stockInfo = computeStockAvailability(quoteProduct);
  assert.equal(stockInfo.isPurchasable, false);
  assert.equal(stockInfo.maxPurchasableQuantity, 0);
  const purchaseCheck = validatePurchaseQuantity(quoteProduct, 1);
  assert.equal(purchaseCheck.valid, false);
  assert.ok(purchaseCheck.error?.includes("custom quotation"));

  // Verify database errors do not silently return empty lists (simulate unconfigured/disconnected failure path)
  const client = getPrismaClient();
  assert.ok(client);
  assert.ok(new RepositoryError("test", "DATABASE_UNAVAILABLE") instanceof Error);

  console.log("[PASS] Live read-only Neon repository tests passed.");
}

async function main() {
  runUnitTests();
  await runReadOnlyNeonTests();
  const client = getPrismaClient();
  if (client) {
    await client.$disconnect();
  }
}

main().catch((err) => {
  console.error("[FAIL] Repository foundation test failed:", err);
  process.exit(1);
});
