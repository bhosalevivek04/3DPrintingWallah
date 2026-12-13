import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvePrismaRuntimeOptions } from "./prisma-runtime-config";

const host = "ep-synthetic-staging.example.aws.neon.tech";
const pooledHost = host.replace("staging.", "staging-pooler.");
const validUrl = `postgresql://fixture:fake-secret@${pooledHost}/neondb?schema=staging_app&sslmode=require`;
const staging = { deployment: "staging", expectedStagingHost: host };

test("explicitly selects the staging schema with either endpoint format", () => {
  assert.deepEqual(resolvePrismaRuntimeOptions(validUrl, staging), { schema: "staging_app" });
  assert.deepEqual(resolvePrismaRuntimeOptions(validUrl.replace(pooledHost, host), staging), { schema: "staging_app" });
});

test("leaves non-staging adapter defaults unchanged", () => {
  assert.equal(resolvePrismaRuntimeOptions(validUrl, {}), undefined);
  assert.equal(resolvePrismaRuntimeOptions(validUrl, { deployment: "production" }), undefined);
});

test("fails closed without an independent expected staging endpoint", () => {
  assert.throws(() => resolvePrismaRuntimeOptions(validUrl, { deployment: "staging" }), /endpoint is missing or invalid/);
  assert.throws(() => resolvePrismaRuntimeOptions(validUrl, { ...staging, expectedStagingHost: validUrl }), /endpoint is missing or invalid/);
});

test("rejects mismatched endpoint, database, schema, or TLS", () => {
  for (const url of [
    validUrl.replace(pooledHost, "ep-synthetic-production.example.aws.neon.tech"),
    validUrl.replace("/neondb", "/other"),
    validUrl.replace("staging_app", "public"),
    validUrl + "&schema=staging_app",
    validUrl.replace("require", "disable"),
    validUrl.replace(pooledHost, `${pooledHost}:8000`),
  ]) {
    assert.throws(() => resolvePrismaRuntimeOptions(url, staging), /does not match/);
  }
});

test("reports invalid URLs without exposing their contents", () => {
  assert.throws(() => resolvePrismaRuntimeOptions("fake-secret-invalid-url", staging), {
    message: "The staging database URL is invalid.",
  });
});
