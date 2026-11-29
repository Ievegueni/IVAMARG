-- AlterTable
ALTER TABLE "FinancialEntry" ADD COLUMN     "decidedAt" TIMESTAMP(3),
ADD COLUMN     "decidedById" TEXT,
ADD COLUMN     "decisionNote" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'APPROVED';

