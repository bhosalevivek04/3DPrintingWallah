import { NextRequest, NextResponse } from "next/server";
import {
  RepositoryError,
  getServerCategoryRepository,
  prismaCategoryRepository,
  shouldUseMockData,
} from "@/lib/repositories";

function parsePositiveInt(raw: string | null, name: string, max: number): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new RepositoryError(
      `Invalid "${name}" parameter. Expected an integer between 1 and ${max}.`,
      "VALIDATION_ERROR"
    );
  }
  return parsed;
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const activeOnly = searchParams.get("activeOnly") === "true";
    const page = parsePositiveInt(searchParams.get("page"), "page", 1000) ?? 1;
    const rawSize = searchParams.get("pageSize") ?? searchParams.get("limit");
    const pageSize = parsePositiveInt(rawSize, "pageSize", 100) ?? 50;

    const useMock = shouldUseMockData();
    const source = useMock ? "mock" : "database";

    if (!useMock) {
      const result = await prismaCategoryRepository.listCategories({
        page,
        pageSize,
        activeOnly,
      });

      return NextResponse.json(
        { success: true, ...result, source },
        {
          status: 200,
          headers: {
            "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
          },
        }
      );
    }

    const mockRepo = getServerCategoryRepository();
    const all = await mockRepo.getAllCategories();
    const filtered = activeOnly ? all.filter((c) => c.isActive) : all;
    const start = (page - 1) * pageSize;
    const paged = filtered.slice(start, start + pageSize);

    return NextResponse.json(
      {
        success: true,
        categories: paged,
        total: filtered.length,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)),
        source,
      },
      { status: 200 }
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

    console.error("[API /api/categories] Unexpected failure");
    return NextResponse.json(
      { success: false, error: "Unable to retrieve categories." },
      { status: 500 }
    );
  }
}
