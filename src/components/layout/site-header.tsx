"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { Menu, ShoppingBag, X } from "lucide-react";
import { siteConfig } from "@/config/site";
import { useCart } from "@/lib/cart/cart-context";

const NAV_ITEMS = [
  { label: "Home", href: "/" },
  { label: "Shop", href: "/shop" },
  { label: "Custom 3D Printing", href: "/custom/3d-printing" },
  { label: "How It Works", href: "/how-it-works" },
  { label: "About", href: "/about" },
  { label: "Track Order", href: "/track-order" },
];

function isActivePath(pathname: string, href: string) {
  return pathname === href || (href !== "/" && pathname.startsWith(href + "/"));
}

export function SiteHeader() {
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const { totalCount, isLoaded } = useCart();
  const count = isLoaded ? totalCount : 0;
  const open = menuPath === pathname;
  const cartActive = pathname === "/cart" || pathname === "/checkout";

  return (
    <header
      className="sticky top-0 z-50 mx-auto w-full max-w-[1440px] px-3 pt-2 sm:px-4 lg:px-8 lg:pt-3"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        setMenuPath(null);
        toggleRef.current?.focus();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setMenuPath(null);
      }}
    >
      <div className="storefront-glass rounded-2xl">
        <div className="flex min-h-14 items-center justify-between gap-2 px-2.5 sm:px-4">
          <Link href="/" className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-lg text-base font-extrabold tracking-tight text-foreground sm:text-lg">
            <Image
              src="/images/Logo.png"
              alt=""
              width={32}
              height={32}
              className="size-8 shrink-0 rounded-md object-contain"
            />
            <span>{siteConfig.name}</span>
          </Link>
          <nav aria-label="Main navigation" className="hidden items-center gap-0.5 lg:flex xl:gap-1">
            {NAV_ITEMS.map(({ href, label }) => (
              <Link
                key={href}
                href={href}
                aria-current={pathname === href ? "page" : undefined}
                data-active={isActivePath(pathname, href)}
                className="storefront-nav-link whitespace-nowrap px-2.5 text-sm xl:px-3.5"
              >
                {label}
              </Link>
            ))}
          </nav>
          <div className="flex shrink-0 items-center gap-1">
            <Link
              href="/cart"
              aria-label={`View cart with ${count} ${count === 1 ? "item" : "items"}`}
              aria-current={pathname === "/cart" ? "page" : undefined}
              data-active={cartActive}
              className="storefront-nav-link justify-center gap-1.5 px-2.5 text-sm"
            >
              <ShoppingBag className="size-4" aria-hidden="true" />
              <span className="hidden sm:inline">Cart</span>
              <span aria-hidden="true">{count}</span>
            </Link>
            <button
              ref={toggleRef}
              type="button"
              aria-label={open ? "Close menu" : "Open menu"}
              aria-expanded={open}
              aria-controls="storefront-mobile-menu"
              onClick={() => setMenuPath(open ? null : pathname)}
              className="storefront-nav-link size-11 justify-center lg:!hidden"
            >
              {open ? <X className="size-5" aria-hidden="true" /> : <Menu className="size-5" aria-hidden="true" />}
            </button>
          </div>
        </div>
        <nav
          id="storefront-mobile-menu"
          aria-label="Main navigation"
          hidden={!open}
          className="absolute inset-x-3 top-full mt-2 max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-2xl border border-border bg-surface p-2 shadow-sm sm:inset-x-4 lg:hidden"
        >
          {NAV_ITEMS.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              aria-current={pathname === href ? "page" : undefined}
              data-active={isActivePath(pathname, href)}
              className="storefront-nav-link flex w-full px-3 text-sm"
              onClick={() => setMenuPath(null)}
            >
              {label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
