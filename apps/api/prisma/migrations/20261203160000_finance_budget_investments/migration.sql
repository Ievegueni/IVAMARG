-- AlterTable
ALTER TABLE "FinancialEntry" ADD COLUMN     "department" TEXT,
ADD COLUMN     "nature" TEXT,
ADD COLUMN     "recurrence" TEXT,
ADD COLUMN     "recurringFromId" TEXT;

-- AlterTable
ALTER TABLE "Payable" ADD COLUMN     "investmentId" TEXT;

-- CreateTable
CREATE TABLE "Investment" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "total" INTEGER NOT NULL,
    "downPayment" INTEGER NOT NULL DEFAULT 0,
    "interestRate" DECIMAL(6,3) NOT NULL DEFAULT 0,
    "installments" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "firstDueDate" DATE NOT NULL,
    "businessLineId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "Investment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BudgetLine" (
    "id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "months" INTEGER[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Investment_number_key" ON "Investment"("number");

-- CreateIndex
CREATE INDEX "Investment_date_idx" ON "Investment"("date");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetLine_year_type_refId_key" ON "BudgetLine"("year", "type", "refId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialEntry_recurringFromId_date_key" ON "FinancialEntry"("recurringFromId", "date");

-- AddForeignKey
ALTER TABLE "Payable" ADD CONSTRAINT "Payable_investmentId_fkey" FOREIGN KEY ("investmentId") REFERENCES "Investment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Investment" ADD CONSTRAINT "Investment_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Investment" ADD CONSTRAINT "Investment_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "EntryCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

