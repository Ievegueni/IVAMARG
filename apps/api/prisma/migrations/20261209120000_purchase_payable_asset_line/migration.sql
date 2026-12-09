-- Bens da empresa por linha de negócio
ALTER TABLE "Asset" ADD COLUMN "businessLineId" TEXT;
CREATE INDEX "Asset_businessLineId_idx" ON "Asset"("businessLineId");

-- Compras: linha de negócio e dívida ao fornecedor criada na recepção
ALTER TABLE "Purchase" ADD COLUMN "businessLineId" TEXT;
ALTER TABLE "Purchase" ADD COLUMN "payableId" TEXT;
CREATE UNIQUE INDEX "Purchase_payableId_key" ON "Purchase"("payableId");
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_payableId_fkey" FOREIGN KEY ("payableId") REFERENCES "Payable"("id") ON DELETE SET NULL ON UPDATE CASCADE;
