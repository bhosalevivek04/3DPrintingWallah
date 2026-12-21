import { NextRequest, NextResponse } from "next/server";
import {
  RepositoryError,
  getServerProductRepository,
  shouldUseMockData,
} from "@/lib/repositories";

const IDENTIFIER_PATTERN = /^[a-zA-Z0-9_-]{1,100}$/;

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ identifier: string }> }
) {
  try {
    const { identifier } = await context.params;
    const trimmed = identifier?.trim() || "";

    if (!IDENTIFIER_PATTERN.test(trimmed)) {
      return NextResponse.json(
        { success: false, error: "Invalid product identifier format." },
        { status: 400 }
      );
    }

    const { searchParams } = new URL(req.url);
    const includeRelated = searchParams.get("includeRelated") === "true";
    const rawRelatedLimit = searchParams.get("relatedLimit");
    let relatedLimit = 3;
    if (rawRelatedLimit !== null) {
      const parsed = Number(rawRelatedLimit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 12) {
        return NextResponse.json(
          { success: false, error: 'Invalid "relatedLimit" (expected 1-12).' },
          { status: 400 }
        );
      }
      relatedLimit = parsed;
    }

    const repo = getServerProductRepository();
    const product =
      (await repo.getProductBySlug(trimmed)) ?? (await repo.getProductById(trimmed));

    if (!product) {
      return NextResponse.json(
        { success: false, error: "Product not found." },
        { status: 404 }
      );
    }

    const related = includeRelated
      ? await repo.getRelatedProducts(product, relatedLimit)
      : undefined;

    return NextResponse.json(
      {
        success: true,
        product,
        ...(related !== undefined ? { related } : {}),
        source: shouldUseMockData() ? "mock" : "database",
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "public, max-age=15, stale-while-revalidate=30",
        },
      }
    );
  } catch (error) {
    if (error instanceof RepositoryError) {
      const status =
        error.code === "VALIDATION_ERROR"
          ? 400
          : error.code === "DATABASE_UNAVAILABLE"
          ? 503
          : 500;
      return NextResponse.json(
        { success: false, error: error.message, code: error.code },
        { status }
      );
    }

    console.error("[API /api/products/[identifier]] Unexpected error");
    return NextResponse.json(
      { success: false, error: "Unable to load product details." },
      { status: 500 }
    );
  }
}
