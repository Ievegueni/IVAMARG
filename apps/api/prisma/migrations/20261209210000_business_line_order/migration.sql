-- Ordem pedida pelo cliente: Uniformes, Jardinagem, Limpeza, Furos, Construção.
UPDATE "BusinessLine" SET "order" = CASE "kind"
  WHEN 'UNIFORMS' THEN 1
  WHEN 'GARDENING' THEN 2
  WHEN 'CLEANING' THEN 3
  WHEN 'BOREHOLE' THEN 4
  WHEN 'CONSTRUCTION' THEN 5
  ELSE "order" END;
