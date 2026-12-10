-- Peça trazida pelo cliente (ex.: só bordar): não consome material da BOM.
ALTER TABLE "OrderLine" ADD COLUMN "clientSupplied" BOOLEAN NOT NULL DEFAULT false;
