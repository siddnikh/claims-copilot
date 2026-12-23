-- AlterTable
ALTER TABLE "LlmCall" ADD COLUMN     "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "Claim_totalBilledPaise_idx" ON "Claim"("totalBilledPaise");

-- Serves the cross-claim duplicate-bill lookup (name = 'billNumber' AND lower(value) = ANY(...)).
-- Expression index: not representable in schema.prisma.
CREATE INDEX "ExtractedField_name_lower_value_idx" ON "ExtractedField"("name", lower("value"));
