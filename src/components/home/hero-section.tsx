import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

export function HeroSection() {
  return (
    <section className="mx-auto grid max-w-[1440px] items-center gap-8 px-4 pt-10 pb-8 sm:pt-14 lg:grid-cols-[0.85fr_1.15fr] lg:gap-14 lg:px-8 lg:pt-16 lg:pb-12" aria-labelledby="home-heading">
      <div className="min-w-0">
        <p className="mb-4 text-xs font-bold tracking-[0.16em] text-primary uppercase">Independent 3D print workshop</p>
        <h1 id="home-heading" className="max-w-[13ch] text-[clamp(2.4rem,7vw,5rem)] leading-[1.02] font-extrabold tracking-[-0.055em] text-balance">
          Turn your ideas into something real.
        </h1>
        <p className="mt-5 max-w-md text-base leading-relaxed text-muted-foreground sm:text-lg">
          Shop useful objects printed layer by layer, or bring us a model for something of your own.
        </p>
        <div className="mt-7 flex flex-col gap-2.5 sm:flex-row">
          <Link href="/shop" className="btn-interactive inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-white hover:bg-primary-hover">
            Explore products <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
          <Link href="/custom/3d-printing" className="btn-interactive inline-flex min-h-12 items-center justify-center rounded-xl border border-border bg-surface px-5 text-sm font-bold hover:bg-surface-muted">
            Start a custom print
          </Link>
        </div>
      </div>
      <figure className="min-w-0 rounded-3xl border border-border bg-surface p-2 shadow-xs">
        <div className="relative aspect-[5/4] overflow-hidden rounded-2xl bg-surface-muted sm:aspect-[4/3]">
          <Image
            src="/images/hero-workshop.webp"
            alt="Blue ribbed planter beside a light printed organizer"
            fill
            sizes="(max-width: 1023px) calc(100vw - 50px), (max-width: 1440px) 53vw, 740px"
            fetchPriority="high"
            className="object-cover"
          />
        </div>
        <figcaption className="flex flex-wrap justify-between gap-x-4 px-2 pt-2.5 pb-1 text-xs text-muted-foreground sm:px-3">
          <span className="font-semibold text-foreground">Form, finish, and function</span>
          <span>Workshop concept render</span>
        </figcaption>
      </figure>
    </section>
  );
}
