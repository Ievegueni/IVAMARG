-- Fornecedores (mercadoria) e prestadores de serviço separados no Financeiro
ALTER TABLE "Supplier" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'SUPPLIER';
ALTER TABLE "Payable" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'SUPPLIER';
CREATE INDEX "Payable_kind_idx" ON "Payable"("kind");
