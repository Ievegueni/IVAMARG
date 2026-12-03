import nodemailer, { type Transporter } from 'nodemailer';
import type { EmailAccount } from '@prisma/client';
import { env } from './env';
import { prisma } from './prisma';

// Email por departamento: cada conta (EmailAccount) tem o seu SMTP e remetente.
// Sem conta indicada usa-se a conta do sistema (isDefault) e, se não houver, o SMTP do .env.

type Sender = { transport: Transporter; from: string; accountId: string | null };

const cache = new Map<string, { stamp: number; transport: Transporter }>();

function transportOf(a: EmailAccount): Transporter {
  const hit = cache.get(a.id);
  if (hit && hit.stamp === a.updatedAt.getTime()) return hit.transport;
  const transport = nodemailer.createTransport({
    host: a.smtpHost,
    port: a.smtpPort,
    secure: a.smtpPort === 465,
    auth: a.smtpUser ? { user: a.smtpUser, pass: a.smtpPass ?? '' } : undefined,
  });
  cache.set(a.id, { stamp: a.updatedAt.getTime(), transport });
  return transport;
}

let envTransport: Transporter | null = null;

export const fromHeader = (a: Pick<EmailAccount, 'fromName' | 'fromEmail'>) => (a.fromName ? `"${a.fromName.replace(/"/g, '')}" <${a.fromEmail}>` : a.fromEmail);

/** Conta e remetente para enviar: a indicada (se activa), a do sistema, ou o .env. */
export async function senderFor(accountId?: string | null): Promise<Sender> {
  let a: EmailAccount | null = null;
  if (accountId) {
    a = await prisma.emailAccount.findUnique({ where: { id: accountId } });
    if (!a) throw new Error('Conta de email não encontrada');
    if (!a.active) throw new Error(`Conta de email ${a.name} desactivada`);
  } else {
    a = await prisma.emailAccount.findFirst({ where: { isDefault: true, active: true } });
  }
  if (a) return { transport: transportOf(a), from: fromHeader(a), accountId: a.id };
  if (!env.SMTP_HOST) throw new Error('Email não configurado (Backoffice → Comunicação → Emails)');
  envTransport ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  return { transport: envTransport, from: env.SMTP_FROM, accountId: null };
}

/** Testa uma conta: verifica a ligação ao SMTP e envia um email. Erros sobem com a mensagem do servidor. */
export async function testAccount(a: EmailAccount, to: string) {
  const transport = transportOf(a);
  await transport.verify();
  return transport.sendMail({ from: fromHeader(a), to, subject: 'Teste de email - Ivamarg', text: `Email de teste da conta "${a.name}" (${a.department}). Se recebeu esta mensagem, a configuração está correcta.` });
}
