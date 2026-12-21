CREATE TYPE "WorkshopPrinterStatus" AS ENUM ('AVAILABLE', 'PRINTING', 'MAINTENANCE', 'OFFLINE');

CREATE TABLE "workshop_printers" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "model" VARCHAR(120) NOT NULL,
    "status" "WorkshopPrinterStatus" NOT NULL DEFAULT 'AVAILABLE',
    "currentJob" VARCHAR(160),
    "availableAt" TIMESTAMP(3),
    "notes" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workshop_printers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "workshop_printers_job_check" CHECK (
        ("status" = 'PRINTING' AND "currentJob" IS NOT NULL AND btrim("currentJob") <> '' AND "availableAt" IS NOT NULL)
        OR ("status" <> 'PRINTING' AND "currentJob" IS NULL)
    ),
    CONSTRAINT "workshop_printers_eta_check" CHECK (
        "status" IN ('PRINTING', 'MAINTENANCE') OR "availableAt" IS NULL
    ),
    CONSTRAINT "workshop_printers_maintenance_check" CHECK (
        "status" <> 'MAINTENANCE' OR ("notes" IS NOT NULL AND btrim("notes") <> '')
    )
);

CREATE UNIQUE INDEX "workshop_printers_name_key" ON "workshop_printers"("name");
