-- WhatsApp por departamento: um número (conta Cloud API) por departamento.
CREATE TABLE "WhatsAppAccount" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "department" TEXT NOT NULL,
    "phoneNumberId" TEXT NOT NULL,
    "displayPhone" TEXT,
    "accessToken" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WhatsAppAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WhatsAppAccount_phoneNumberId_key" ON "WhatsAppAccount"("phoneNumberId");

ALTER TABLE "User" ADD COLUMN "department" TEXT;

ALTER TABLE "Conversation" ADD COLUMN "accountId" TEXT;
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "WhatsAppAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
DROP INDEX "Conversation_channel_externalId_key";
-- O mesmo contacto pode falar com números diferentes (uma conversa por número); null conta como valor.
CREATE UNIQUE INDEX "Conversation_channel_externalId_accountId_key" ON "Conversation"("channel", "externalId", "accountId") NULLS NOT DISTINCT;

ALTER TABLE "Automation" ADD COLUMN "accountId" TEXT;
ALTER TABLE "Automation" ADD CONSTRAINT "Automation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "WhatsAppAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
