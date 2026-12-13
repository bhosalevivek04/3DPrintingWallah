import { NextRequest, NextResponse } from "next/server";
import {
  RepositoryError,
  getServerCategoryRepository,
  prismaCategoryRepository,
  shouldUseMockData,
} from "@/lib/repositories";

const IDENTIFIER_PATTERN = /^[a-zA-Z0-9_-]{1,100}$/;

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ identifier: string }> }
) {
  try {
    const { identifier } = await context.params;
    const trimmed = identifier?.trim() || "";

    if (!IDENTIFIER_PATTERN.test(trimmed)) {
      return NextResponse.json(
        { success: false, error: "Invalid category identifier format." },
        { status: 400 }
      );
    }

    const useMock = shouldUseMockData();
    const source = useMock ? "mock" : "database";

    let category = null;
    if (!useMock) {
      category =
        (await prismaCategoryRepository.getCategoryBySlug(trimmed)) ??
        (await prismaCategoryRepository.getCategoryById(trimmed));
    } else {
      const mockRepo = getServerCategoryRepository();
      const all = await mockRepo.getAllCategories();
      category =
        all.find(
          (c) =>
            c.slug.toLowerCase() === trimmed.toLowerCase() || c.id === trimmed
        ) ?? null;
    }

    if (!category) {
      return NextResponse.json(
        { success: false, error: "Category not found." },
        { status: 404 }
      );
    }

    return NextResponse.json(
      { success: true, category, source },
      {
        status: 200,
        headers: {
          "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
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

    console.error("[API /api/categories/[identifier]] Unexpected failure");
    return NextResponse.json(
      { success: false, error: "Unable to retrieve category details." },
      { status: 500 }
    );
  }
}
