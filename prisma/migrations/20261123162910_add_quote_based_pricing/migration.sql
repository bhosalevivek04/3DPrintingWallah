-- AlterTable
ALTER TABLE "products" ADD COLUMN     "isQuoteBased" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "price" DROP NOT NULL;
