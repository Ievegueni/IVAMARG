-- Receção de email por IMAP (por conta/departamento) e assunto nas mensagens de email.
ALTER TABLE "EmailAccount"
  ADD COLUMN "imapEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "imapHost" TEXT,
  ADD COLUMN "imapPort" INTEGER NOT NULL DEFAULT 993,
  ADD COLUMN "imapUser" TEXT,
  ADD COLUMN "imapPass" TEXT,
  ADD COLUMN "imapUidValidity" BIGINT,
  ADD COLUMN "imapLastUid" INTEGER,
  ADD COLUMN "imapCheckedAt" TIMESTAMP(3),
  ADD COLUMN "imapError" TEXT;

ALTER TABLE "Message" ADD COLUMN "subject" TEXT;
