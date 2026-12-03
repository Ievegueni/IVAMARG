-- Email por departamento: uma conta SMTP por departamento; isDefault = conta do sistema.
CREATE TABLE "EmailAccount" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "department" TEXT NOT NULL,
    "fromName" TEXT,
    "fromEmail" TEXT NOT NULL,
    "smtpHost" TEXT NOT NULL,
    "smtpPort" INTEGER NOT NULL DEFAULT 587,
    "smtpUser" TEXT,
    "smtpPass" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EmailAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EmailAccount_fromEmail_key" ON "EmailAccount"("fromEmail");

ALTER TABLE "Conversation" ADD COLUMN "emailAccountId" TEXT;
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_emailAccountId_fkey" FOREIGN KEY ("emailAccountId") REFERENCES "EmailAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
DROP INDEX "Conversation_channel_externalId_accountId_key";
-- Uma conversa por (canal, contacto, número WhatsApp, conta de email); null conta como valor.
CREATE UNIQUE INDEX "Conversation_channel_externalId_accountId_emailAccountId_key" ON "Conversation"("channel", "externalId", "accountId", "emailAccountId") NULLS NOT DISTINCT;

ALTER TABLE "Automation" ADD COLUMN "emailAccountId" TEXT;
ALTER TABLE "Automation" ADD CONSTRAINT "Automation_emailAccountId_fkey" FOREIGN KEY ("emailAccountId") REFERENCES "EmailAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
