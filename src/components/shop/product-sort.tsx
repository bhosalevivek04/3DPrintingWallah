"use client";

import React from "react";
import { ArrowUpDown } from "lucide-react";

export type SortOption =
  | "recommended"
  | "price-low"
  | "price-high"
  | "newest"
  | "rating";

interface ProductSortProps {
  currentSort: SortOption;
  onSortChange: (sort: SortOption) => void;
  resultCount: number;
  onOpenMobileFilters: () => void;
  activeFilterCount: number;
}

export function ProductSortBar({
  currentSort,
  onSortChange,
  resultCount,
  onOpenMobileFilters,
  activeFilterCount,
}: ProductSortProps) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border py-3 sm:justify-between">
      {/* Mobile Filter Toggle */}
      <button
        type="button"
        onClick={onOpenMobileFilters}
        className="inline-flex min-h-11 shrink-0 items-center gap-2 px-3 py-2 lg:hidden rounded-xl text-xs sm:text-sm font-semibold bg-white border border-[var(--border)] text-[var(--foreground)] hover:bg-[var(--accent)]"
      >
        <ArrowUpDown className="h-4 w-4 text-[var(--primary)]" />
        <span>Filters</span>
        {activeFilterCount > 0 && (
          <span className="h-4 w-4 rounded-full text-[10px] font-bold bg-[var(--primary)] text-white flex items-center justify-center">
            {activeFilterCount}
          </span>
        )}
      </button>

      {/* Product count */}
      <p className="text-xs text-muted-foreground sm:text-sm">
        Showing <strong className="text-[var(--foreground)]">{resultCount}</strong> items
      </p>

      {/* Sort Select */}
      <div className="ml-auto flex min-w-0 max-w-full items-center gap-2">
        <label htmlFor="product-sort" className="sr-only text-xs font-medium text-muted-foreground sm:not-sr-only">
          Sort by:
        </label>
        <select
          id="product-sort"
          value={currentSort}
          onChange={(e) => onSortChange(e.target.value as SortOption)}
          className="min-h-11 min-w-0 max-w-full px-3 pr-8 rounded-xl border border-[var(--border)] bg-white text-xs sm:text-sm font-medium text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] cursor-pointer"
        >
          <option value="recommended">Recommended</option>
          <option value="price-low">Price: Low to High</option>
          <option value="price-high">Price: High to Low</option>
          <option value="newest">Newest First</option>
          <option value="rating">Top Rated</option>
        </select>
      </div>
    </div>
  );
}
