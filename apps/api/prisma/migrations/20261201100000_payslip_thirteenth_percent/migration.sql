-- 13.º mês passa a ser por trabalhador: % guardada em cada recibo (herda a % que estava na folha).
ALTER TABLE "Payslip" ADD COLUMN "thirteenthPercent" DOUBLE PRECISION NOT NULL DEFAULT 0;
UPDATE "Payslip" p SET "thirteenthPercent" = r."thirteenthPercent" FROM "PayrollRun" r WHERE p."runId" = r.id AND p.thirteenth > 0;
