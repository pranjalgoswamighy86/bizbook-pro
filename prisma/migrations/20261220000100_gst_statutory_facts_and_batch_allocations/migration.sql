-- Additive only. No existing rows are modified; new columns are nullable.
ALTER TABLE "Tenant"
  ADD COLUMN "aatoAmount" DOUBLE PRECISION,
  ADD COLUMN "aatoFinancialYear" TEXT;

ALTER TABLE "Sale"
  ADD COLUMN "placeOfSupply" TEXT,
  ADD COLUMN "shipToName" TEXT,
  ADD COLUMN "shipToAddress" TEXT,
  ADD COLUMN "shipToPin" TEXT,
  ADD COLUMN "shipToStateCode" TEXT;

CREATE TABLE "BatchAllocation" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "inventoryItemId" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceId" TEXT NOT NULL,
  "quantity" DOUBLE PRECISION NOT NULL,
  "reversedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BatchAllocation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BatchAllocation_tenantId_sourceType_sourceId_idx" ON "BatchAllocation"("tenantId", "sourceType", "sourceId");
CREATE INDEX "BatchAllocation_batchId_idx" ON "BatchAllocation"("batchId");
ALTER TABLE "BatchAllocation" ADD CONSTRAINT "BatchAllocation_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
