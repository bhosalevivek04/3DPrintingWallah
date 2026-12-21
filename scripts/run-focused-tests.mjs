import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const suites = {
  security: [
    "src/lib/repositories/persistence-policy.test.mjs",
    "src/lib/db/prisma-env.test.ts",
    "src/lib/db/prisma-runtime-config.test.ts",
    "src/lib/tracking/public-tracking-handlers.test.ts",
    "src/lib/auth/admin-auth.test.ts",
  ],
  orders: [
    "src/lib/repositories/order-creation-mocked.test.ts",
    "src/lib/repositories/order-payment-integrity.test.ts",
    "src/lib/repositories/order-payment-transaction-mocked.test.ts",
    "src/lib/admin/admin-orders.test.ts",
  ],
  admin: [
    "src/lib/auth/admin-auth.test.ts",
    "src/lib/admin/admin-orders.test.ts",
    "src/lib/admin/admin-printers.test.ts",
    "src/lib/repositories/repository-foundation.test.ts",
  ],
  storage: [
    "src/lib/storage/r2-storage.test.ts",
    "src/lib/storage/custom-print-storage.test.ts",
    "src/lib/preview/stl-preview.test.ts",
  ],
};

const allSuites = [...new Set(Object.values(suites).flat())];
const group = process.argv[2] ?? "all";
const selected = group === "all" ? allSuites : suites[group];

if (!selected) {
  console.error("Unknown test group " + group + ". Choose: all, " + Object.keys(suites).join(", ") + ".");
  process.exit(2);
}

const missing = selected.filter((suite) => !existsSync(path.resolve(suite)));
if (missing.length > 0) {
  console.error("Configured test suite file(s) missing: " + missing.join(", "));
  process.exit(2);
}

// These suites load dotenv themselves. Existing environment keys prevent dotenv
// from importing local production credentials and keep all provider I/O disabled.
const env = {
  ...process.env,
  NODE_ENV: "test",
  DATABASE_URL: "",
  DIRECT_URL: "",
  USE_MOCK_DATA: "",
  PRISMA_ENV_FILE: "",
  APP_DEPLOYMENT_ENV: "",
  STAGING_NEON_HOST: "",
  SMTP_HOST: "",
  SMTP_USER: "",
  SMTP_PASS: "",
  AUTH_SECRET: "synthetic-focused-test-signing-key",
  RESEND_API_KEY: "",
  R2_ACCOUNT_ID: "",
  R2_ACCESS_KEY_ID: "",
  R2_SECRET_ACCESS_KEY: "",
  R2_BUCKET_NAME: "",
  ALLOW_R2_TEST_DATABASE_WRITE: "false",
  ALLOW_CUSTOM_PRINT_TEST_DATABASE_WRITE: "false",
  ALLOW_DASHBOARD_TEST_DATABASE_WRITE: "false",
};

console.log("Running isolated " + group + " regression suites (" + selected.length + " files).");
console.log("Database URLs and external provider credentials are cleared in the test process.");

const javascriptSuites = selected.filter((suite) => suite.endsWith(".mjs"));
const typescriptSuites = selected.filter((suite) => !suite.endsWith(".mjs"));
let exitCode = 0;

if (javascriptSuites.length > 0) {
  const result = spawnSync(
    process.execPath,
    ["--test", ...javascriptSuites],
    { env, stdio: "inherit" }
  );
  if (result.error) {
    console.error("Unable to start the Node.js test runner:", result.error.message);
    exitCode = 1;
  } else if (result.status !== 0) {
    exitCode = result.status ?? 1;
  }
}

if (typescriptSuites.length > 0) {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "--test", ...typescriptSuites],
    { env, stdio: "inherit" }
  );
  if (result.error) {
    console.error("Unable to start the TypeScript test runner:", result.error.message);
    exitCode = 1;
  } else if (result.status !== 0) {
    exitCode = result.status ?? 1;
  }
}

process.exit(exitCode);
