import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();

import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { getPrismaClient } from "@/lib/db/prisma";
import {
  ADMIN_SESSION_COOKIE_NAME,
  signSessionToken,
} from "@/lib/auth/session";
import type { AdminRole } from "@/lib/auth/permissions";
import type {
  AdminAuthStore,
  PersistentSessionLookupResult,
  SafeAdminAccount,
} from "@/lib/repositories/admin-auth-repository";
import {
  CloudflareR2StorageAdapter,
  MAX_MODEL_FILE_SIZE_BYTES,
  isValidPrivateModelKey,
} from "@/services/storage-adapter";
import {
  handleAdminModelFileDownload,
  handleCustomerModelFileDownload,
  handleRequestModelUploadUrl,
  type R2ModelFileLookupResult,
} from "@/lib/storage/r2-handlers";
import {
  validateCustomPrintPayload,
  validateUploadUrlRequestPayload,
} from "@/lib/validations/custom-print-schema";
import { prismaCustomPrintRepository } from "@/lib/repositories/custom-print-repository";
import { ModelStorageStatus } from "@prisma/client";
import {
  issueCustomerDownloadAuthorization,
  issueUploadAuthorization,
  verifyUploadAuthorization,
} from "@/lib/storage/r2-authorizations";

const TEST_SECRET = "test_only_auth_secret_for_step_4_11a_r2_1234567890";
const TEST_R2_CREDS = {
  accountId: "testacct1234567890",
  accessKeyId: "R2TESTACCESSKEY123",
  secretAccessKey: "R2TESTSECRETKEY1234567890abcdef",
  bucketName: "newtronlabs-models-private",
};

function makeJsonPost(urlPath: string, body: unknown, origin?: string): NextRequest {
  if (urlPath.endsWith("/upload-url") && body && typeof body === "object") {
    body = {
      customerEmail: "fixture-1@example.test",
      idempotencyKey: "r2-test-idempotency-0001",
      ...(body as Record<string, unknown>),
    };
  }
  const headers = new Headers();
  headers.set("host", "localhost:3000");
  headers.set("content-type", "application/json");
  if (origin || urlPath.endsWith("/upload-url")) headers.set("origin", origin || "http://localhost:3000");
  return new NextRequest(`http://localhost:3000${urlPath}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function makeGet(urlPath: string, cookie?: string): NextRequest {
  const headers = new Headers();
  headers.set("host", "localhost:3000");
  if (cookie) {
    headers.set("cookie", `${ADMIN_SESSION_COOKIE_NAME}=${cookie}`);
  }
  return new NextRequest(`http://localhost:3000${urlPath}`, {
    method: "GET",
    headers,
  });
}

function createInMemoryAuthStore(roles: AdminRole[]) {
  const users = new Map<string, SafeAdminAccount>();
  const sessions = new Map<string, PersistentSessionLookupResult>();

  for (const role of roles) {
    const id = `r2-admin-${role.toLowerCase()}`;
    users.set(id, {
      id,
      email: `${role.toLowerCase()}@r2.test.local`,
      name: `R2 ${role}`,
      role,
      isActive: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }

  const store: AdminAuthStore = {
    async findByEmailWithHash() {
      return null;
    },
    async findById(id: string) {
      return users.get(id) ?? null;
    },
    async recordFailedLoginAttempt() {
      return { failedLoginAttempts: 0, lockedUntil: null };
    },
    async recordSuccessfulLogin() {},
    async createSession(input) {
      const user = users.get(input.adminId)!;
      const record = {
        id: `sess-${input.adminId}`,
        adminId: input.adminId,
        expiresAt: input.expiresAt,
        revokedAt: null,
        createdAt: new Date(),
        lastSeenAt: new Date(),
      };
      sessions.set(input.tokenHash, {
        session: record,
        user,
        passwordUpdatedAt: new Date("2026-11-01T00:00:00Z"),
      });
      return record;
    },
    async findSessionByTokenHash(tokenHash: string) {
      return sessions.get(tokenHash) ?? null;
    },
    async revokeSessionByTokenHash() {
      return { revoked: false };
    },
    async revokeAllSessionsForAdmin() {
      return 0;
    },
    async touchSessionLastSeen() {},
    async recordAuditEvent() {},
  };

  const tokens = new Map<AdminRole, string>();
  return {
    store,
    async init() {
      for (const role of roles) {
        const adminId = `r2-admin-${role.toLowerCase()}`;
        const signed = await signSessionToken(adminId, {
          secretOverride: TEST_SECRET,
        });
        await store.createSession({
          adminId,
          tokenHash: signed.tokenHash,
          expiresAt: new Date(Date.now() + 3600_000),
        });
        tokens.set(role, signed.token);
      }
    },
    tokenFor(role: AdminRole): string {
      return tokens.get(role)!;
    },
  };
}

async function runTests() {
  console.log("Running Phase 4 Step 4.11A Cloudflare R2 Storage Tests...");

  const authHarness = createInMemoryAuthStore([
    "SUPER_ADMIN",
    "WORKSHOP_LEAD",
    "BILLING",
  ]);
  await authHarness.init();

  const mockR2Adapter = new CloudflareR2StorageAdapter({
    credentialsOverride: TEST_R2_CREDS,
    fetchFn: async (input, init) => {
      const url = String(input);
      if (init?.method === "HEAD" && url.includes("missing-object")) {
        return new Response(null, { status: 404 });
      }
      if (init?.method === "HEAD" && url.includes("oversized-object")) {
        return new Response(null, {
          status: 200,
          headers: { "content-length": String(MAX_MODEL_FILE_SIZE_BYTES + 1024) },
        });
      }
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "content-length": "2048576",
            "content-type": "model/stl",
            etag: '"abc123"',
          },
        });
      }
      if (init?.method === "GET") {
        return new Response(new Uint8Array([0x67, 0x6c, 0x54, 0x46]), { status: 206 });
      }
      return new Response(null, { status: 200 });
    },
  });

  const unconfiguredAdapter = new CloudflareR2StorageAdapter({
    credentialsOverride: null,
  });

  // 1. Successful presigned upload URL generation for all 5 supported formats
  {
    for (const fileName of [
      "bracket.stl",
      "housing.obj",
      "assembly.3mf",
      "preview.glb",
      "scene.gltf",
    ]) {
      const res = await handleRequestModelUploadUrl(
        makeJsonPost(
          "/api/custom-print-requests/upload-url",
          {
            fileName,
            fileSize: 1024 * 512,
            contentType: "application/octet-stream",
          },
          "http://localhost:3000"
        ),
        { storage: mockR2Adapter, checkUploadRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }) }
      );
      assert.equal(res.status, 200, `${fileName} should succeed`);
      const body = await res.json();
      assert.equal(body.provider, "cloudflare_r2");
      assert.ok(isValidPrivateModelKey(body.fileKey));
      assert.ok(body.uploadUrl.includes("X-Amz-Algorithm=AWS4-HMAC-SHA256"));
      assert.ok(body.uploadUrl.includes("X-Amz-Signature="));
      assert.ok(body.uploadAuthorization);
      assert.match(decodeURIComponent(body.uploadUrl), /X-Amz-SignedHeaders=content-type;host;if-none-match/i);
      assert.ok(body.uploadUrl.includes(TEST_R2_CREDS.bucketName));
      assert.match(res.headers.get("cache-control") || "", /no-store/);
    }
    console.log("  [PASS] 1. Presigned SigV4 PUT upload URL for STL/OBJ/3MF/GLB/GLTF");
  }

  // 2. Invalid extension, magic-byte mismatch, oversized & empty file rejection
  {
    const badExt = await handleRequestModelUploadUrl(
      makeJsonPost("/api/custom-print-requests/upload-url", {
        fileName: "malware.exe",
        fileSize: 1024,
        contentType: "application/octet-stream",
      }),
      { storage: mockR2Adapter, checkUploadRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }) }
    );
    assert.equal(badExt.status, 400);

    const badMagic = validateUploadUrlRequestPayload({
      fileName: "fake.glb",
      fileSize: 1024,
      contentType: "model/gltf-binary",
      headerHex: "4d5a9000", // PE/MZ executable header disguised as .glb
    });
    assert.equal(badMagic.success, false);

    const oversized = await handleRequestModelUploadUrl(
      makeJsonPost("/api/custom-print-requests/upload-url", {
        fileName: "huge.stl",
        fileSize: MAX_MODEL_FILE_SIZE_BYTES + 1,
        contentType: "model/stl",
      }),
      { storage: mockR2Adapter, checkUploadRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }) }
    );
    assert.equal(oversized.status, 400);

    const emptyFile = await handleRequestModelUploadUrl(
      makeJsonPost("/api/custom-print-requests/upload-url", {
        fileName: "empty.stl",
        fileSize: 0,
        contentType: "model/stl",
      }),
      { storage: mockR2Adapter, checkUploadRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }) }
    );
    assert.equal(emptyFile.status, 400);

    const csrfCrossOrigin = await handleRequestModelUploadUrl(
      makeJsonPost(
        "/api/custom-print-requests/upload-url",
        { fileName: "part.stl", fileSize: 1024, contentType: "model/stl" },
        "https://evil.example.com"
      ),
      { storage: mockR2Adapter, checkUploadRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }) }
    );
    assert.equal(csrfCrossOrigin.status, 403);
    console.log("  [PASS] 2. Invalid extension, magic-byte mismatch, >50MB, 0B, and CSRF rejection");
  }

  // 2b. Signed upload grant expiry, missing same-origin authorization, and request throttling
  {
    const grantInput = {
      key: "models/20261205/uuid1234-part.stl",
      email: "fixture-1@example.test",
      idempotencyKey: "r2-test-idempotency-expiry",
      fileName: "part.stl",
      fileSize: 1024,
    };
    const expired = await issueUploadAuthorization(grantInput, 0, TEST_SECRET);
    assert.equal(await verifyUploadAuthorization(expired, TEST_SECRET), null);
    const missingOrigin = new NextRequest("http://localhost:3000/api/custom-print-requests/upload-url", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(grantInput),
    });
    assert.equal((await handleRequestModelUploadUrl(missingOrigin, { storage: mockR2Adapter })).status, 403);
    const limited = await handleRequestModelUploadUrl(
      makeJsonPost("/api/custom-print-requests/upload-url", { fileName: "part.stl", fileSize: 1024, contentType: "model/stl" }),
      { storage: mockR2Adapter, checkUploadRateLimit: () => ({ allowed: false, retryAfterSeconds: 120 }) }
    );
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "120");
    console.log("  [PASS] 2b. Expired authorization, missing origin, and upload rate limit");
  }

  // 3. Path traversal & unsafe object keys rejected; failed R2 HEAD detected
  {
    assert.equal(isValidPrivateModelKey("../etc/passwd"), false);
    assert.equal(isValidPrivateModelKey("models/../secret.stl"), false);
    assert.equal(isValidPrivateModelKey("public/model.stl"), false);

    const badKeyPayload = validateCustomPrintPayload(
      {
        modelFile: {
          id: "m1",
          name: "part.stl",
          size: 1024,
          formattedSize: "1 KB",
          extension: ".stl",
          mimeType: "model/stl",
          storageKey: "models/../traversal.stl",
        },
        requirements: {
          technology: "fdm",
          material: "PLA",
          color: "Black",
          surfaceFinish: "Standard Finish",
          quantity: 1,
          dimensions: { useOriginal: true, unit: "mm" },
        },
        customer: {
          fullName: "Test User",
          email: "fixture-2@example.test",
          phone: "9876543210",
          consentGiven: true,
        },
      },
      { isR2Configured: true }
    );
    assert.equal(badKeyPayload.success, false);

    const missingHead = await mockR2Adapter.headObject(
      "models/20261205/missing-object-part.stl"
    );
    assert.equal(missingHead.exists, false);

    const validHead = await mockR2Adapter.headObject(
      "models/20261205/valid-uuid-1234-part.stl"
    );
    assert.equal(validHead.exists, true);
    assert.equal(validHead.contentLength, 2048576);
    assert.deepEqual(Array.from((await mockR2Adapter.readObjectHeader("models/20261205/valid-uuid-1234-part.stl")) || []), [0x67, 0x6c, 0x54, 0x46]);
    console.log("  [PASS] 3. Path traversal rejection & R2 HEAD object verification");
  }

  // 4. Missing R2 configuration fallback
  {
    const fallbackRes = await handleRequestModelUploadUrl(
      makeJsonPost("/api/custom-print-requests/upload-url", {
        fileName: "part.stl",
        fileSize: 2048,
        contentType: "model/stl",
      }),
        { storage: unconfiguredAdapter, checkUploadRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }) }
    );
    assert.equal(fallbackRes.status, 200);
    const fallbackBody = await fallbackRes.json();
    assert.equal(fallbackBody.isConfigured, false);
    assert.equal(fallbackBody.provider, "local_indexeddb_fallback");
    assert.equal(fallbackBody.uploadUrl, undefined);

    const noDownload = await unconfiguredAdapter.getSignedDownloadUrl(
      "models/20261205/valid-uuid-1234-part.stl"
    );
    assert.equal(noDownload, null);
    console.log("  [PASS] 4. Missing R2 configuration cleanly falls back without faking URLs");
  }

  // 5. Authorized admin & customer file downloads + cross-customer prevention
  {
    const uploadedRecord: R2ModelFileLookupResult = {
      referenceId: "NWL-REQ-20261205-9001",
      customerEmail: "fixture-1@example.test",
      fileName: "drone_arm.stl",
      r2Key: "models/20261205/uuid1234-drone_arm.stl",
      storageStatus: ModelStorageStatus.UPLOADED_TO_R2,
      contentType: "model/stl",
      sizeBytes: 2048576,
    };
    const localRecord: R2ModelFileLookupResult = {
      ...uploadedRecord,
      referenceId: "NWL-REQ-20261205-9002",
      r2Key: "pending-local-cache/NWL-REQ-20261205-9002/m1",
      storageStatus: ModelStorageStatus.LOCAL_CACHE_ONLY,
    };
    const missingR2Record: R2ModelFileLookupResult = {
      ...uploadedRecord,
      referenceId: "NWL-REQ-20261205-9003",
      r2Key: "models/20261205/uuid1234-missing-object.stl",
    };

    const deps = {
      storage: mockR2Adapter,
      authorizationSecretOverride: TEST_SECRET,
      authOptions: {
        secretOverride: TEST_SECRET,
        authStoreOverride: authHarness.store,
      },
      lookupModelFile: async (ref: string) =>
        ref === uploadedRecord.referenceId
          ? uploadedRecord
          : ref === localRecord.referenceId
          ? localRecord
          : ref === missingR2Record.referenceId
          ? missingR2Record
          : null,
    };

    // Unauthenticated admin -> 401
    const unauth = await handleAdminModelFileDownload(
      makeGet(`/api/admin/custom-prints/${uploadedRecord.referenceId}/file`),
      uploadedRecord.referenceId,
      deps
    );
    assert.equal(unauth.status, 401);

    // BILLING role (no custom_prints:read) -> 403
    const forbiddenRole = await handleAdminModelFileDownload(
      makeGet(`/api/admin/custom-prints/${uploadedRecord.referenceId}/file`, authHarness.tokenFor("BILLING")),
      uploadedRecord.referenceId,
      deps
    );
    assert.equal(forbiddenRole.status, 403);

    // WORKSHOP_LEAD -> 200 + short-lived SigV4 GET URL
    const adminOk = await handleAdminModelFileDownload(
      makeGet(`/api/admin/custom-prints/${uploadedRecord.referenceId}/file`, authHarness.tokenFor("WORKSHOP_LEAD")),
      uploadedRecord.referenceId,
      deps
    );
    assert.equal(adminOk.status, 200);
    const adminBody = await adminOk.json();
    assert.ok(adminBody.downloadUrl.includes("X-Amz-Signature="));
    assert.ok(adminBody.downloadUrl.includes("response-content-disposition="));
    assert.equal(adminBody.expiresInSeconds, 120);
    assert.match(adminOk.headers.get("cache-control") || "", /no-store/);

    // LOCAL_CACHE_ONLY -> 404
    const localOnlyRes = await handleAdminModelFileDownload(
      makeGet(`/api/admin/custom-prints/${localRecord.referenceId}/file`, authHarness.tokenFor("SUPER_ADMIN")),
      localRecord.referenceId,
      deps
    );
    assert.equal(localOnlyRes.status, 404);

    const missingObjectRes = await handleAdminModelFileDownload(
      makeGet(`/api/admin/custom-prints/${missingR2Record.referenceId}/file`, authHarness.tokenFor("SUPER_ADMIN")),
      missingR2Record.referenceId,
      deps
    );
    assert.equal(missingObjectRes.status, 404);

    const storageUnavailable = await handleAdminModelFileDownload(
      makeGet(`/api/admin/custom-prints/${uploadedRecord.referenceId}/file`, authHarness.tokenFor("SUPER_ADMIN")),
      uploadedRecord.referenceId,
      { ...deps, storage: unconfiguredAdapter }
    );
    assert.equal(storageUnavailable.status, 503);

    // Customer download: missing email -> 401, wrong email -> 403, matching email -> 200
    const custNoEmail = await handleCustomerModelFileDownload(
      makeGet(`/api/custom-print-requests/${uploadedRecord.referenceId}/file`),
      uploadedRecord.referenceId,
      deps
    );
    assert.equal(custNoEmail.status, 401);

    const ownerGrant = await issueCustomerDownloadAuthorization(uploadedRecord.referenceId, "fixture-1@example.test", undefined, TEST_SECRET);
    const attackerGrant = await issueCustomerDownloadAuthorization(uploadedRecord.referenceId, "fixture-3@example.test", undefined, TEST_SECRET);
    const custWrongEmail = await handleCustomerModelFileDownload(
      makeGet(`/api/custom-print-requests/${uploadedRecord.referenceId}/file?access=${attackerGrant}`),
      uploadedRecord.referenceId,
      deps
    );
    assert.equal(custWrongEmail.status, 403);

    const custOk = await handleCustomerModelFileDownload(
      makeGet(`/api/custom-print-requests/${uploadedRecord.referenceId}/file?access=${ownerGrant}`),
      uploadedRecord.referenceId,
      deps
    );
    assert.equal(custOk.status, 200);
    const custBody = await custOk.json();
    assert.ok(custBody.downloadUrl.includes("X-Amz-Signature="));
    const customerRedirect = await handleCustomerModelFileDownload(
      makeGet(`/api/custom-print-requests/${uploadedRecord.referenceId}/file?access=${ownerGrant}&download=1`),
      uploadedRecord.referenceId,
      deps
    );
    assert.equal(customerRedirect.status, 302);
    assert.match(customerRedirect.headers.get("location") || "", /X-Amz-Signature=/);
    assert.equal(customerRedirect.headers.get("referrer-policy"), "no-referrer");
    console.log("  [PASS] 5. Authorized admin/customer downloads & cross-customer access blocked");
  }

  // The live Neon section is opt-in; default test execution never writes to a configured database.
  if (process.env.ALLOW_R2_TEST_DATABASE_WRITE !== "true") {
    console.log("  [SKIP] Live Neon persistence tests require ALLOW_R2_TEST_DATABASE_WRITE=true.");
    return;
  }

  // 6. Live Neon DB persistence: UPLOADED_TO_R2 status + persisted idempotencyKey retry safety
  const prisma = getPrismaClient();
  if (!prisma) {
    throw new Error("DATABASE_URL is required for live Neon R2 persistence test.");
  }

  const suffix = `${Date.now()}`;
  const idemKey = `r2-idem-test-${suffix}`;
  const testEmail = `r2-persist-${suffix}@example.com`;
  let createdRef = "";

  try {
    const validated = validateCustomPrintPayload(
      {
        modelFile: {
          id: `model-${suffix}`,
          name: "enclosure_top.3mf",
          size: 2048576,
          formattedSize: "1.95 MB",
          extension: ".3mf",
          mimeType: "model/3mf",
          storageKey: `models/20261205/testuuid-${suffix}-enclosure_top.3mf`,
          sha256Hash:
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        },
        requirements: {
          technology: "fdm",
          material: "PETG",
          color: "Black",
          surfaceFinish: "Standard Finish",
          quantity: 2,
          dimensions: { useOriginal: true, unit: "mm" },
        },
        customer: {
          fullName: "R2 Persistence Tester",
          email: testEmail,
          phone: "9876543210",
          consentGiven: true,
        },
      },
      { headerIdempotencyKey: idemKey, isR2Configured: true }
    );
    assert.equal(validated.success, true);

    const first = await prismaCustomPrintRepository.createRequest(validated.data!, {
      idempotencyKey: idemKey,
    });
    createdRef = first.request.referenceId;
    assert.equal(first.isDuplicate, false);
    assert.equal(
      first.request.modelFile.storageKey,
      `models/20261205/testuuid-${suffix}-enclosure_top.3mf`
    );

    const dbRow = await prisma.customPrintRequest.findUnique({
      where: { referenceId: createdRef },
      include: { modelFiles: true },
    });
    assert.ok(dbRow);
    assert.equal(dbRow.idempotencyKey, idemKey);
    assert.equal(dbRow.modelFiles[0].storageStatus, ModelStorageStatus.UPLOADED_TO_R2);
    assert.equal(
      dbRow.modelFiles[0].sha256Hash,
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    );

    // Retry with same idempotencyKey -> returns existing request without duplicate
    const retry = await prismaCustomPrintRepository.createRequest(validated.data!, {
      idempotencyKey: idemKey,
    });
    assert.equal(retry.isDuplicate, true);
    assert.equal(retry.request.referenceId, createdRef);

    const downloadLookup =
      await prismaCustomPrintRepository.getModelFileForAuthorizedDownload(createdRef);
    assert.ok(downloadLookup);
    assert.equal(downloadLookup.storageStatus, ModelStorageStatus.UPLOADED_TO_R2);
    assert.equal(downloadLookup.customerEmail, testEmail);
    console.log("  [PASS] 6. Live Neon ModelStorageStatus=UPLOADED_TO_R2 & idempotency retry safety");
  } finally {
    if (createdRef) {
      await prisma.customPrintRequest.deleteMany({
        where: { referenceId: createdRef },
      });
    }
    await prisma.customer.deleteMany({
      where: { email: testEmail },
    });
  }

  console.log("\nALL PHASE 4 STEP 4.11A R2 STORAGE TESTS PASSED!");
}

runTests().catch((err) => {
  console.error("Step 4.11A R2 test suite failed:", err);
  process.exit(1);
});
