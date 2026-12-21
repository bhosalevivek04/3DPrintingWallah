-- CreateEnum
CREATE TYPE "ModelStorageStatus" AS ENUM ('LOCAL_CACHE_ONLY', 'UPLOADED_TO_R2', 'ARCHIVED');

-- AlterTable
ALTER TABLE "admin_users" ADD COLUMN     "failedLoginAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lastLoginAt" TIMESTAMP(3),
ADD COLUMN     "lockedUntil" TIMESTAMP(3),
ADD COLUMN     "passwordUpdatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "contact_enquiries" ADD COLUMN     "idempotencyKey" TEXT;

-- AlterTable
ALTER TABLE "custom_print_requests" ADD COLUMN     "idempotencyKey" TEXT;

-- AlterTable
ALTER TABLE "custom_print_requirements" ADD COLUMN     "dimensions" JSONB,
ADD COLUMN     "referenceImages" JSONB,
ADD COLUMN     "technology" TEXT NOT NULL DEFAULT 'recommend';

-- AlterTable
ALTER TABLE "model_files" ADD COLUMN     "storageStatus" "ModelStorageStatus" NOT NULL DEFAULT 'LOCAL_CACHE_ONLY',
ALTER COLUMN "r2Key" DROP NOT NULL;

-- AlterTable
ALTER TABLE "order_request_items" ADD COLUMN     "sku" TEXT;

-- AlterTable
ALTER TABLE "order_requests" ADD COLUMN     "city" TEXT,
ADD COLUMN     "company" TEXT,
ADD COLUMN     "customerInstructions" TEXT,
ADD COLUMN     "deliveryAddress" TEXT,
ADD COLUMN     "idempotencyKey" TEXT,
ADD COLUMN     "pinCode" TEXT,
ADD COLUMN     "preferredContactMethod" TEXT DEFAULT 'whatsapp',
ADD COLUMN     "recipientEmail" TEXT,
ADD COLUMN     "recipientName" TEXT,
ADD COLUMN     "recipientPhone" TEXT,
ADD COLUMN     "state" TEXT;

-- CreateTable
CREATE TABLE "admin_sessions" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admin_sessions_tokenHash_key" ON "admin_sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "admin_sessions_adminId_expiresAt_idx" ON "admin_sessions"("adminId", "expiresAt");

-- CreateIndex
CREATE INDEX "admin_sessions_expiresAt_idx" ON "admin_sessions"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "contact_enquiries_idempotencyKey_key" ON "contact_enquiries"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "custom_print_requests_idempotencyKey_key" ON "custom_print_requests"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "order_requests_idempotencyKey_key" ON "order_requests"("idempotencyKey");

-- AddForeignKey
ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================
-- Safe Data Preservation Backfills (Additive / Non-Destructive)
-- ============================================================

-- 1. Backfill historical SKU snapshots on existing OrderRequestItem rows
UPDATE "order_request_items" ori
SET "sku" = p."sku"
FROM "products" p
WHERE ori."productId" = p."id"
  AND ori."sku" IS NULL;

-- 2. Backfill order-level delivery & contact snapshots from Customer
UPDATE "order_requests" o
SET
  "recipientName"   = COALESCE(o."recipientName", c."fullName"),
  "recipientEmail"  = COALESCE(o."recipientEmail", c."email"),
  "recipientPhone"  = COALESCE(o."recipientPhone", c."phone"),
  "company"         = COALESCE(o."company", c."company"),
  "deliveryAddress" = COALESCE(o."deliveryAddress", c."deliveryAddress"),
  "city"            = COALESCE(o."city", c."city"),
  "state"           = COALESCE(o."state", c."state"),
  "pinCode"         = COALESCE(o."pinCode", c."pinCode")
FROM "customers" c
WHERE o."customerId" = c."id";

-- 3. Normalize existing ModelFile R2 metadata & clean placeholder r2Keys
UPDATE "model_files"
SET "storageStatus" = 'UPLOADED_TO_R2'
WHERE "r2Key" IS NOT NULL
  AND "r2Key" LIKE 'models/%';

UPDATE "model_files"
SET "r2Key" = NULL,
    "storageStatus" = 'LOCAL_CACHE_ONLY'
WHERE "r2Key" IS NOT NULL
  AND "r2Key" LIKE 'pending-local-cache/%';

-- 4. Extract legacy "tech:<value>" encoding from CustomPrintRequirement.infillDensity
UPDATE "custom_print_requirements"
SET "technology" = SUBSTRING("infillDensity" FROM 6),
    "infillDensity" = NULL
WHERE "infillDensity" LIKE 'tech:%';
