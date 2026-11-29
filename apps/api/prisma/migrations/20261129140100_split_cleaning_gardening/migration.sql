-- Separa "Limpeza e jardinagem" em duas linhas de negócio. A linha existente (com o histórico) passa a "Limpeza";
-- "Jardinagem" é criada com os mesmos estados do funil. Só corre se ainda não existir uma linha de jardinagem.
UPDATE "BusinessLine" SET "name" = 'Limpeza', "updatedAt" = NOW()
WHERE "kind" = 'CLEANING' AND "name" = 'Limpeza e jardinagem';

INSERT INTO "BusinessLine" ("id", "name", "kind", "active", "order", "createdAt", "updatedAt")
SELECT 'bl_gardening', 'Jardinagem', 'GARDENING', true, (SELECT COALESCE(MAX("order"), 0) + 1 FROM "BusinessLine"), NOW(), NOW()
WHERE EXISTS (SELECT 1 FROM "BusinessLine" WHERE "kind" = 'CLEANING')
  AND NOT EXISTS (SELECT 1 FROM "BusinessLine" WHERE "kind" = 'GARDENING');

INSERT INTO "PipelineStage" ("id", "businessLineId", "name", "order", "isWon", "isLost", "active", "createdAt", "updatedAt")
SELECT 'ps_gard_' || s."order", 'bl_gardening', s."name", s."order", s."isWon", s."isLost", s."active", NOW(), NOW()
FROM "PipelineStage" s
WHERE s."businessLineId" = (SELECT "id" FROM "BusinessLine" WHERE "kind" = 'CLEANING' ORDER BY "createdAt" LIMIT 1)
  AND EXISTS (SELECT 1 FROM "BusinessLine" WHERE "id" = 'bl_gardening')
  AND NOT EXISTS (SELECT 1 FROM "PipelineStage" WHERE "businessLineId" = 'bl_gardening');
