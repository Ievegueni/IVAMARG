-- Catálogo: categoria, marca, custo, unidade e IVA por modelo
ALTER TABLE "ProductModel" ADD COLUMN "costPrice" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "category" TEXT,
ADD COLUMN "brand" TEXT,
ADD COLUMN "unit" TEXT NOT NULL DEFAULT 'un',
ADD COLUMN "vatRate" INTEGER NOT NULL DEFAULT 14;
