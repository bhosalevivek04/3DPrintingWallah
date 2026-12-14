import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Container } from "@/components/ui/container";
import type { AdminCategory } from "@/types/admin";

const editorialImages: Record<string, string> = {
  "desk-accessories": "/images/product-desk-tray.webp",
  planters: "/images/product-ribbed-planter.webp",
  "home-decor": "/images/hero-workshop.webp",
};

const preferredCollections = ["desk-accessories", "planters", "home-decor"];

export function HomeCollections({ categories }: { categories: AdminCategory[] }) {
  const featured = preferredCollections.flatMap((slug) => {
    const category = categories.find((item) => item.slug === slug);
    return category ? [category] : [];
  }).slice(0, 2);
  const collections = featured.map((category) => ({
    title: category.name,
    href: `/shop?${new URLSearchParams({ category: category.name })}`,
    image: editorialImages[category.slug],
  }));
  collections.push({ title: "Custom 3D printing", href: "/custom/3d-printing", image: "/images/custom-print-progress.webp" });

  return (
    <section aria-labelledby="collections-heading">
      <Container className="py-10 sm:py-14">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-x-5 gap-y-1">
          <div>
            <p className="mb-1 text-xs font-bold tracking-widest text-primary uppercase">Find your starting point</p>
            <h2 id="collections-heading" className="text-2xl font-extrabold tracking-tight sm:text-4xl">Explore the workshop</h2>
          </div>
          <Link href="/shop" className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary hover:underline">
            All collections <ArrowUpRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
        <ul className={collections.length === 3 ? "grid gap-3 sm:grid-cols-3 lg:grid-cols-[1.3fr_1fr_1fr]" : "grid gap-3 sm:grid-cols-2"}>
          {collections.map(({ title, href, image }) => (
            <li key={href} className="min-w-0">
              <Link href={href} className="group flex h-full flex-col rounded-2xl border border-border bg-surface p-2 hover:border-primary">
                <div className="relative aspect-[16/9] overflow-hidden rounded-xl bg-surface-muted sm:aspect-[4/3]">
                  <Image src={image} alt="" fill sizes="(max-width: 639px) 95vw, (max-width: 1023px) 48vw, 42vw" className="object-cover motion-safe:transition-transform motion-safe:group-hover:scale-105" />
                </div>
                <div className="flex min-h-12 items-center justify-between gap-2 px-2 font-bold text-foreground">
                  {title}
                  <ArrowUpRight className="size-4 shrink-0 text-primary" aria-hidden="true" />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </Container>
    </section>
  );
}
