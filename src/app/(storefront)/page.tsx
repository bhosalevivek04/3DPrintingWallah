import Link from "next/link";
import { ArrowRight, Box, Layers3, MessagesSquare } from "lucide-react";
import { HeroSection } from "@/components/home/hero-section";
import { HomeCollections } from "@/components/home/home-collections";
import { CustomPrintingSection } from "@/components/home/custom-printing-section";
import { HowItWorksSection } from "@/components/home/how-it-works-section";
import { FAQSection } from "@/components/home/faq-section";
import { Container } from "@/components/ui/container";
import { ProductCard } from "@/components/shop/product-card";
import { getServerCategoryRepository, getServerProductRepository } from "@/lib/repositories";
import type { Metadata } from "next";

export const revalidate = 60;

export const metadata: Metadata = {
  title: "3D Printing Wallah — Ideas into objects. Made with 3D Printing Wallah.",
  description:
    "3D Printing Wallah creates custom 3D-printed products and brings your ideas to life. Find an everyday object, make it personal, or start something of your own.",
};

const workshopHighlights = [
  { icon: Box, label: "Ready-to-browse designs" },
  { icon: Layers3, label: "Your own 3D model welcome" },
  { icon: MessagesSquare, label: "Workshop review before printing" },
];

export default async function HomePage() {
  const [products, categories] = await Promise.all([
    getServerProductRepository().getAllProducts(),
    getServerCategoryRepository().getAllCategories(),
  ]);
  const spotlight = [
    ...products.filter((product) => product.featured || product.bestseller),
    ...products.filter((product) => !product.featured && !product.bestseller),
  ].slice(0, 4);

  return (
    <>
      <HeroSection />
      <Container className="pb-4">
        <ul aria-label="About the workshop" className="grid gap-y-3 text-sm font-semibold text-muted-foreground sm:grid-cols-3 sm:gap-x-4">
          {workshopHighlights.map(({ icon: Icon, label }) => (
            <li key={label} className="flex items-center gap-2.5 border-t border-border pt-3">
              <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
              {label}
            </li>
          ))}
        </ul>
      </Container>
      <HomeCollections categories={categories.filter((category) => category.isActive)} />
      {spotlight.length > 0 && (
        <section aria-labelledby="spotlight-heading">
          <Container className="pb-12 sm:pb-16">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-x-5 gap-y-1">
              <div>
                <p className="mb-1 text-xs font-bold tracking-widest text-primary uppercase">From the catalogue</p>
                <h2 id="spotlight-heading" className="text-2xl font-extrabold tracking-tight sm:text-4xl">Workshop picks</h2>
              </div>
              <Link href="/shop" className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary hover:underline">
                Browse all products <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </div>
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {spotlight.map((product) => (
                <li key={product.id} className="flex min-w-0 flex-col">
                  <ProductCard product={product} />
                </li>
              ))}
            </ul>
          </Container>
        </section>
      )}
      <CustomPrintingSection />
      <HowItWorksSection />
      <FAQSection />
    </>
  );
}
