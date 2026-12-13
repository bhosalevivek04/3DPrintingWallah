import React, { Suspense } from "react";
import { Container } from "@/components/ui/container";
import {
  getServerCategoryRepository,
  getServerProductRepository,
} from "@/lib/repositories";
import { ShopCatalogClient } from "@/components/shop/shop-catalog-client";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import type { ProductCategory } from "@/types/product";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Shop 3D Printed Creations — Figurines, Planters & Desk Decor",
  description:
    "Explore NewtronLabs' curated catalogue of 3D-printed products: architectural planters, modular organisers, figurines, miniatures, and custom bespoke gifts.",
};

interface ShopPageProps {
  searchParams?: Promise<{
    category?: string;
    sort?: string;
    q?: string;
    page?: string;
  }>;
}

export default async function ShopPage({ searchParams }: ShopPageProps) {
  const resolved = searchParams ? await searchParams : {};
  const productRepo = getServerProductRepository();
  const categoryRepo = getServerCategoryRepository();

  const [products, allCategories] = await Promise.all([
    productRepo.getAllProducts(),
    categoryRepo.getAllCategories(),
  ]);

  const initialCategories: ProductCategory[] = ["All Products"];
  for (const cat of allCategories.filter((c) => c.isActive)) {
    if (!initialCategories.includes(cat.name as ProductCategory)) {
      initialCategories.push(cat.name as ProductCategory);
    }
    if (
      cat.subcategories.includes("Anime Figures") &&
      !initialCategories.includes("Anime Figures")
    ) {
      initialCategories.push("Anime Figures");
    }
  }

  return (
    <div className="pt-4 pb-12 sm:pb-16 bg-[var(--background)] min-h-[calc(100vh-64px)]">
      <Container>
        <Breadcrumbs items={[{ label: "Shop" }]} className="mb-4 sm:mb-6" />

        <Suspense fallback={<div className="py-20 text-center text-sm text-[var(--muted-foreground)]">Loading shop catalogue...</div>}>
          <ShopCatalogClient
            initialProducts={products}
            initialCategories={initialCategories}
            serverCategory={resolved.category}
            serverSort={resolved.sort}
            serverQuery={resolved.q}
            serverPage={resolved.page ? parseInt(resolved.page, 10) : undefined}
          />
        </Suspense>
      </Container>
    </div>
  );
}
