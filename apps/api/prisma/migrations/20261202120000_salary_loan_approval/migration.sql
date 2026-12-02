-- Vales/empréstimos passam a ter pedido e aprovação (como as férias).
-- Os já registados ficam aprovados (ou cancelados, se anulados) e continuam a descontar como antes.
ALTER TABLE "SalaryLoan" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'APPROVED';
ALTER TABLE "SalaryLoan" ADD COLUMN "method" TEXT;
ALTER TABLE "SalaryLoan" ADD COLUMN "comment" TEXT;
ALTER TABLE "SalaryLoan" ADD COLUMN "decidedById" TEXT;
ALTER TABLE "SalaryLoan" ADD COLUMN "decidedAt" TIMESTAMP(3);
UPDATE "SalaryLoan" SET "status" = 'CANCELLED' WHERE "cancelledAt" IS NOT NULL;
UPDATE "SalaryLoan" SET "decidedById" = "createdById", "decidedAt" = "createdAt";
ALTER TABLE "SalaryLoan" ALTER COLUMN "status" SET DEFAULT 'PENDING';
CREATE INDEX "SalaryLoan_status_idx" ON "SalaryLoan"("status");
