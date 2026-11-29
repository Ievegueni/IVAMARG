-- AlterTable
ALTER TABLE "FinancialEntry" ADD COLUMN     "salaryLoanId" TEXT;

-- AlterTable
ALTER TABLE "PayrollRun" ADD COLUMN     "thirteenthPercent" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Payslip" ADD COLUMN     "headAllowance" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "loanDeduction" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "thirteenth" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "EmployeeBiometric" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "device" TEXT NOT NULL,
    "code" TEXT NOT NULL,

    CONSTRAINT "EmployeeBiometric_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalaryLoan" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'ADVANCE',
    "amount" INTEGER NOT NULL,
    "instalment" INTEGER NOT NULL,
    "startPeriod" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "notes" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalaryLoan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoanDeduction" (
    "id" TEXT NOT NULL,
    "loanId" TEXT NOT NULL,
    "payslipId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,

    CONSTRAINT "LoanDeduction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmployeeBiometric_employeeId_idx" ON "EmployeeBiometric"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeBiometric_device_code_key" ON "EmployeeBiometric"("device", "code");

-- CreateIndex
CREATE INDEX "SalaryLoan_employeeId_idx" ON "SalaryLoan"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "LoanDeduction_loanId_payslipId_key" ON "LoanDeduction"("loanId", "payslipId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialEntry_salaryLoanId_key" ON "FinancialEntry"("salaryLoanId");

-- Migrar n.º biométricos existentes para o relógio "Principal"
INSERT INTO "EmployeeBiometric" ("id", "employeeId", "device", "code")
SELECT 'bio_' || "id", "id", 'Principal', "biometricId" FROM "Employee" WHERE "biometricId" IS NOT NULL;

-- DropIndex
DROP INDEX "Employee_biometricId_key";

-- AlterTable
ALTER TABLE "Employee" DROP COLUMN "biometricId",
ADD COLUMN     "headAllowance" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "shift" TEXT;

-- AddForeignKey
ALTER TABLE "EmployeeBiometric" ADD CONSTRAINT "EmployeeBiometric_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryLoan" ADD CONSTRAINT "SalaryLoan_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanDeduction" ADD CONSTRAINT "LoanDeduction_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "SalaryLoan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanDeduction" ADD CONSTRAINT "LoanDeduction_payslipId_fkey" FOREIGN KEY ("payslipId") REFERENCES "Payslip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

