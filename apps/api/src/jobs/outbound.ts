import type { Job } from 'bullmq';
import { senderFor } from '../lib/mailer';
import { logged } from './integration-log';
import { queue } from './queues';

type EmailJob = { channel: 'email'; to: string; subject: string; html: string; emailAccountId?: string | null };
type MessageJob = { channel: 'message'; messageId: string };
type DirectJob = { channel: 'direct'; via: 'WHATSAPP' | 'SMS'; to: string; text: string; waTemplate?: string | null; waLanguage?: string; params?: string[]; accountId?: string | null };

/** Email de sistema. emailAccountId = conta do departamento; vazio = conta do sistema (ou .env). */
export const sendEmail = (to: string, subject: string, html: string, emailAccountId?: string | null) =>
  queue('outbound').add('email', { channel: 'email', to, subject, html, emailAccountId: emailAccountId ?? null } satisfies EmailJob);

/** Fila outbound: emails de sistema, mensagens de conversas (WhatsApp/Messenger/Instagram/SMS/email) e alertas directos. */
export async function processOutbound(job: Job<EmailJob | MessageJob | DirectJob>) {
  const d = job.data;
  if (d.channel === 'message') {
    const { deliverMessage } = await import('../modules/communication/service');
    return deliverMessage(d.messageId, job.attemptsMade, job.opts.attempts ?? 1);
  }
  if (d.channel === 'direct') {
    const { deliverDirect } = await import('../modules/communication/automations');
    return deliverDirect(d);
  }
  const { transport, from, accountId } = await senderFor(d.emailAccountId);
  await logged('smtp', 'send', { to: d.to, subject: d.subject, emailAccountId: accountId }, () => transport.sendMail({ from, to: d.to, subject: d.subject, html: d.html }));
}
