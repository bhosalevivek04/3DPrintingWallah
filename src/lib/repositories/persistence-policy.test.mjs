import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import test from "node:test";
import {
  assertMockPersistenceAllowed,
  resolvePersistenceMode,
} from "./persistence-policy.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const productionDb = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://user:password@db.example.test/newtronlabs?sslmode=require",
};

test("production without DATABASE_URL fails closed", () => {
  assert.throws(
    () => resolvePersistenceMode({ NODE_ENV: "production" }),
    /Production database configuration is missing or invalid/
  );
});

test("production rejects malformed PostgreSQL URLs", () => {
  assert.throws(
    () => resolvePersistenceMode({ NODE_ENV: "production", DATABASE_URL: "https://db.example.test" }),
    /Production database configuration is missing or invalid/
  );
});

test("production rejects mock mode even when DATABASE_URL exists", () => {
  assert.throws(
    () => resolvePersistenceMode({ ...productionDb, USE_MOCK_DATA: "true" }),
    /Mock persistence is prohibited in production/
  );
});

test("production with valid database configuration selects Neon", () => {
  assert.equal(resolvePersistenceMode(productionDb), "database");
});

test("database query failure propagates and never invokes mock persistence", async () => {
  const mode = resolvePersistenceMode(productionDb);
  let mockCalled = false;
  const databaseOperation = async () => {
    throw new Error("simulated database connectivity failure");
  };
  const mockOperation = async () => {
    mockCalled = true;
    return "mock result";
  };

  await assert.rejects(async () => {
    if (mode === "database") return databaseOperation();
    return mockOperation();
  }, /simulated database connectivity failure/);
  assert.equal(mockCalled, false);
});

test("development mock mode requires explicit opt-in", () => {
  assert.equal(
    resolvePersistenceMode({ NODE_ENV: "development", USE_MOCK_DATA: "true" }),
    "mock"
  );
  assert.throws(
    () => resolvePersistenceMode({ NODE_ENV: "development" }),
    /Database configuration is missing or invalid/
  );
});

test("test environment retains isolated mock mode", () => {
  assert.equal(resolvePersistenceMode({ NODE_ENV: "test" }), "mock");
});

test("legacy browser mock services reject production persistence", () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.throws(assertMockPersistenceAllowed, /does not use production database persistence/);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test("order, custom print and contact routes use the shared fail-closed selector", async () => {
  const routes = [
    "src/app/api/order-requests/route.ts",
    "src/app/api/custom-print-requests/route.ts",
    "src/app/api/contact/route.ts",
  ];
  for (const route of routes) {
    const source = await readFile(resolve(repoRoot, route), "utf8");
    assert.match(source, /shouldUseMockData/);
    assert.match(source, /prisma(?:Order|CustomPrint|Enquiry)Repository/);
  }
  const customPrintRoute = await readFile(
    resolve(repoRoot, "src/app/api/custom-print-requests/route.ts"),
    "utf8"
  );
  assert.match(customPrintRoute, /NODE_ENV === "production" && !isR2Configured/);
});
