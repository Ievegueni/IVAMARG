import type { EmailAccount } from '@prisma/client';
import { convert } from 'html-to-text';
import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import { notify, usersWithPermission } from '../lib/notify';
import { prisma } from '../lib/prisma';
import { putFile } from '../lib/storage';
import { storeInbound, type InboundMessage } from '../modules/communication/service';
import { logged } from './integration-log';
import { queue } from './queues';

// Receção de email por IMAP: de minuto a minuto o worker lê a INBOX de cada conta com imapEnabled
// (em modo só leitura: nada é apagado nem marcado como lido no servidor) e cria/actualiza a conversa
// de email do remetente nessa conta (departamento). Progresso guardado em imapUidValidity/imapLastUid.

const FIRST_SYNC_DAYS = 7; // na primeira leitura importa os emails dos últimos 7 dias
const BATCH = 50; // emails por conta e por minuto (o resto fica para a volta seguinte)
const MAX_EMAIL_BYTES = 30 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const MAX_BODY_CHARS = 20_000;

export function imapClient(a: EmailAccount) {
  if (!a.imapHost) throw new Error('Servidor IMAP em falta');
  const user = a.imapUser || a.smtpUser || a.fromEmail;
  const pass = a.imapPass ?? a.smtpPass ?? '';
  return new ImapFlow({
    host: a.imapHost,
    port: a.imapPort,
    secure: a.imapPort === 993,
    auth: { user, pass },
    logger: false,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 120_000,
  });
}

/** Testa a receção: entra na caixa e conta os emails da INBOX. */
export async function testImap(a: EmailAccount) {
  const client = imapClient(a);
  await client.connect();
  try {
    const mb = await client.mailboxOpen('INBOX', { readOnly: true });
    return { messages: mb.exists };
  } finally {
    await client.logout().catch(() => client.close());
  }
}

const AUTO_SENDER = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i;

/** Newsletters, respostas automáticas e devoluções não entram na caixa (nem criam leads). */
function automaticReason(p: ParsedMail, from: string) {
  const h = p.headers;
  const auto = String(h.get('auto-submitted') ?? '').toLowerCase();
  if (auto && auto !== 'no') return 'auto-submitted';
  if (/^(bulk|list|junk)$/i.test(String(h.get('precedence') ?? '').trim())) return 'precedence';
  if (h.has('list') || h.has('list-unsubscribe') || h.has('list-id')) return 'lista/newsletter'; // o mailparser junta os List-* em 'list'
  if (AUTO_SENDER.test(from)) return 'remetente automático';
  return null;
}

/** Grava um email: mensagem de texto (com assunto) + uma mensagem por anexo. */
async function importEmail(a: EmailAccount, uid: number, uidValidity: bigint, source: Buffer, internalDate?: Date) {
  let p: ParsedMail;
  try {
    p = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true });
  } catch (err) {
    await logged('imap', 'inbound.skipped', { account: a.fromEmail, uid, reason: 'não foi possível ler o email', error: String(err) }, async () => null);
    return 'skipped';
  }
  const sender = p.from?.value?.[0];
  const from = sender?.address?.trim().toLowerCase();
  if (!from) return 'skipped';
  if (from === a.fromEmail.toLowerCase()) return 'skipped'; // cópias do que a própria conta enviou
  const reason = automaticReason(p, from);
  if (reason) {
    await logged('imap', 'inbound.skipped', { account: a.fromEmail, uid, from, subject: p.subject, reason }, async () => null);
    return 'skipped';
  }
  const messageId = p.messageId?.trim() || `imap:${a.id}:${uidValidity}:${uid}`;
  if (await prisma.message.findUnique({ where: { externalId: messageId } })) return 'duplicate';

  const now = new Date();
  const date = p.date && !Number.isNaN(p.date.getTime()) ? p.date : internalDate ?? now;
  const at = date > now ? now : date;
  const text = p.text?.trim() ? p.text : p.html ? convert(p.html, { wordwrap: false, selectors: [{ selector: 'img', format: 'skip' }, { selector: 'a', options: { ignoreHref: true } }] }) : '';
  let body = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (body.length > MAX_BODY_CHARS) body = `${body.slice(0, MAX_BODY_CHARS)}\n\n[… email cortado; veja o original na caixa de correio]`;

  const files: InboundMessage[] = [];
  const tooBig: string[] = [];
  let i = 0;
  for (const att of p.attachments ?? []) {
    if (att.related) continue; // imagens embutidas no corpo (assinaturas, logótipos)
    i++;
    const name = att.filename || `anexo-${i}`;
    if (att.size > MAX_ATTACHMENT_BYTES) {
      tooBig.push(`${name} (${Math.round(att.size / 1048576)} MB)`);
      continue;
    }
    const key = await putFile(att.content, 'email', name);
    files.push({ type: att.contentType?.startsWith('image/') ? 'IMAGE' : 'DOCUMENT', body: name, mediaId: key, externalId: `${messageId}#${i}` });
  }
  if (tooBig.length) body = `${body}\n\n[Anexos não importados, máx. 15 MB: ${tooBig.join(', ')}; veja-os na caixa de correio]`.trim();
  const messages: InboundMessage[] = [{ type: 'TEXT', subject: p.subject?.trim() || '(sem assunto)', body: body || null, externalId: messageId }, ...files];
  await storeInbound({ channel: 'EMAIL', from, externalId: from, name: sender?.name?.trim() || null, emailAccountId: a.id, at, messages });
  return 'stored';
}

/** Lê os emails novos de uma conta. Devolve quantos gravou. */
export async function pollAccount(a: EmailAccount) {
  const client = imapClient(a);
  await client.connect();
  let stored = 0;
  let skipped = 0;
  try {
    const mb = await client.mailboxOpen('INBOX', { readOnly: true });
    const resync = a.imapUidValidity == null || a.imapUidValidity !== mb.uidValidity || a.imapLastUid == null;
    let uids: number[];
    if (resync) {
      // datas dos últimos 500 emails, filtradas aqui (alguns servidores tratam mal o SEARCH SINCE)
      const since = Date.now() - FIRST_SYNC_DAYS * 86400000;
      uids = [];
      if (mb.exists) {
        for await (const m of client.fetch(`${Math.max(1, mb.exists - 499)}:*`, { uid: true, internalDate: true })) {
          if (m.internalDate && new Date(m.internalDate).getTime() >= since) uids.push(m.uid);
        }
      }
    } else {
      uids = mb.exists && mb.uidNext > a.imapLastUid! + 1 ? ((await client.search({ uid: `${a.imapLastUid! + 1}:*` }, { uid: true })) || []) : [];
      uids = uids.filter((u) => u > a.imapLastUid!);
    }
    uids.sort((x, y) => x - y);
    const todo = uids.slice(0, BATCH);
    let lastUid = resync ? (todo.length ? todo[0] - 1 : mb.uidNext - 1) : a.imapLastUid!;
    for (const uid of todo) {
      const meta = await client.fetchOne(String(uid), { uid: true, size: true, internalDate: true }, { uid: true });
      if (meta && (meta.size ?? 0) <= MAX_EMAIL_BYTES) {
        const msg = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
        if (msg && msg.source) {
          const internal = meta.internalDate ? new Date(meta.internalDate) : undefined;
          const r = await importEmail(a, uid, mb.uidValidity, msg.source, internal);
          if (r === 'stored') stored++;
          else skipped++;
        }
      } else if (meta) {
        skipped++;
        await logged('imap', 'inbound.skipped', { account: a.fromEmail, uid, reason: `email com ${Math.round((meta.size ?? 0) / 1048576)} MB` }, async () => null);
      }
      lastUid = uid;
      // grava o progresso email a email: uma falha a meio não repete os anteriores
      await prisma.emailAccount.update({ where: { id: a.id }, data: { imapUidValidity: mb.uidValidity, imapLastUid: lastUid } });
    }
    await prisma.emailAccount.update({ where: { id: a.id }, data: { imapUidValidity: mb.uidValidity, imapLastUid: lastUid, imapCheckedAt: new Date(), imapError: null } });
  } finally {
    await client.logout().catch(() => client.close());
  }
  return { stored, skipped };
}

/** Fila email-inbound (de minuto a minuto): todas as contas activas com receção ligada. */
export async function processEmailInbound() {
  const accounts = await prisma.emailAccount.findMany({ where: { active: true, imapEnabled: true, imapHost: { not: null } } });
  const result: Record<string, unknown> = {};
  for (const a of accounts) {
    try {
      result[a.fromEmail] = await pollAccount(a);
    } catch (err) {
      const msg = String((err as { responseText?: string }).responseText || (err as Error).message || err).slice(0, 300);
      result[a.fromEmail] = { error: msg };
      await prisma.emailAccount.update({ where: { id: a.id }, data: { imapError: msg, imapCheckedAt: new Date() } });
      if (!a.imapError) {
        // avisa só quando começa a falhar (não de minuto a minuto)
        await logged('imap', 'poll.error', { account: a.fromEmail }, async () => { throw err; }).catch(() => null);
        await notify(await usersWithPermission('admin.edit'), {
          title: `Email ${a.fromEmail}: a receção falhou`,
          body: `${msg}. Verifique em Backoffice → Comunicação → Emails.`,
          link: '/backoffice/comunicacao',
        });
      }
    }
  }
  return result;
}

export async function scheduleEmailInbound() {
  await queue('email-inbound').upsertJobScheduler('poll', { every: 60_000 }, { name: 'poll', opts: { attempts: 1, removeOnComplete: 100, removeOnFail: 100 } });
}
