import { automationSchema, conversationUpdateSchema, emailAccountSchema, emailTestSchema, listQuerySchema, newConversationSchema, normalizePhone, sendMessageSchema, simulateInboundSchema, templateSchema, whatsappAccountSchema } from '@ivamarg/shared';
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { audit, ctxOf } from '../../lib/audit';
import { env } from '../../lib/env';
import { AppError, notFound } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { isEnabled } from '../../lib/settings';
import { getClient } from '../clients/service';
import { accountPublic, credsFor, emailAccountPublic, findOrCreateConversation, listDepartments, pickAccountFor, pickEmailAccountFor } from './accounts';
import { testAccount } from '../../lib/mailer';
import { testImap } from '../../jobs/email-inbound';
import { signedUrl } from '../../lib/storage';
import * as calls from './calls';
import * as comms from './service';

type Id = { Params: { id: string } };

export async function communicationRoutes(app: FastifyInstance) {
  const view = { preHandler: app.guard('communication.view') };
  const create = { preHandler: app.guard('communication.create') };
  const cfg = { preHandler: app.guard('backoffice.edit') };

  app.get('/conversations', view, (req) =>
    comms.listConversations(req.currentUser!, listQuerySchema.extend({ channel: z.string().optional(), status: z.string().optional(), assigneeId: z.string().optional(), clientId: z.string().optional(), accountId: z.string().optional(), emailAccountId: z.string().optional() }).parse(req.query)),
  );
  app.get<Id>('/conversations/:id', view, (req) => comms.getConversation(req.currentUser!, req.params.id));
  app.patch<Id>('/conversations/:id', { preHandler: app.guard('communication.edit') }, async (req) => {
    const before = await comms.getConversation(req.currentUser!, req.params.id);
    const d = conversationUpdateSchema.parse(req.body);
    if (d.clientId) await getClient(req.currentUser!, d.clientId);
    const after = await prisma.conversation.update({ where: { id: before.id }, data: d });
    await audit(ctxOf(req), { entity: 'Conversation', entityId: before.id, action: 'update', before: { status: before.status, assigneeId: before.assigneeId, clientId: before.clientId }, after: d });
    return after;
  });
  app.post<Id>('/conversations/:id/messages', create, (req) => comms.sendMessage(ctxOf(req), req.currentUser!, req.params.id, sendMessageSchema.parse(req.body)));

  /** Nova conversa iniciada por nós (email, SMS ou WhatsApp com template) a partir da ficha do cliente. */
  app.post('/conversations', create, async (req) => {
    const d = newConversationSchema.parse(req.body);
    if (d.channel === 'MESSENGER' || d.channel === 'INSTAGRAM') throw new AppError(400, 'CANNOT_START', 'Messenger/Instagram: só é possível responder a mensagens recebidas');
    const client = await getClient(req.currentUser!, d.clientId);
    const externalId = d.channel === 'EMAIL' ? d.to.toLowerCase() : normalizePhone(d.to);
    // WhatsApp: sai pelo número do departamento de quem inicia (ou o escolhido).
    const accountId = d.channel === 'WHATSAPP' ? await pickAccountFor(req.currentUser!, d.accountId) : null;
    // Email: sai pela conta do departamento de quem inicia (ou a escolhida); sem conta, pela do sistema.
    const emailAccountId = d.channel === 'EMAIL' ? await pickEmailAccountFor(req.currentUser!, d.emailAccountId) : null;
    return findOrCreateConversation(prisma, { channel: d.channel, externalId, accountId, emailAccountId }, { contactName: client.name, clientId: client.id, assigneeId: req.currentUser!.id }, { clientId: client.id });
  });

  /** Media recebida (WhatsApp): pedida à Meta com o token, a pedido. */
  app.get<Id>('/messages/:id/media', view, async (req, reply) => {
    const m = await prisma.message.findUnique({ where: { id: req.params.id }, include: { conversation: true } });
    if (!m?.mediaId) throw notFound('Media');
    await comms.getConversation(req.currentUser!, m.conversationId); // valida acesso
    if (m.conversation.channel === 'EMAIL') return reply.redirect(signedUrl(m.mediaId, 300, m.body ?? undefined)); // anexo guardado por nós
    if (m.conversation.channel !== 'WHATSAPP') return reply.redirect(m.mediaId); // Messenger/IG: URL directo
    const { accessToken } = await credsFor(m.conversation.accountId);
    if (!accessToken) throw new AppError(503, 'NOT_CONFIGURED', 'WhatsApp não configurado');
    const auth = { Authorization: `Bearer ${accessToken}` };
    const meta = await (await fetch(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/${m.mediaId}`, { headers: auth })).json();
    const file = await fetch(meta.url, { headers: auth });
    if (!file.ok) throw new AppError(502, 'META_ERROR', 'Não foi possível obter o ficheiro');
    return reply.type(meta.mime_type ?? 'application/octet-stream').header('X-Content-Type-Options', 'nosniff').send(Buffer.from(await file.arrayBuffer()));
  });

  // ── Chamadas WhatsApp (flag whatsapp.calls) ──
  app.get('/calls/active', view, (req) => calls.activeCalls(req.currentUser!));
  app.get<Id>('/calls/:id', view, async (req) => {
    const c = await prisma.callLog.findFirst({ where: { id: req.params.id, conversation: await comms.conversationScope(req.currentUser!) } });
    if (!c) throw notFound('Chamada');
    return c;
  });
  app.post<Id>('/calls/:id/accept', create, (req) => calls.acceptCall(ctxOf(req), req.currentUser!, req.params.id, z.object({ sdp: z.string().default('') }).parse(req.body ?? {}).sdp));
  app.post<Id>('/calls/:id/reject', create, (req) => calls.rejectCall(ctxOf(req), req.currentUser!, req.params.id));
  app.post<Id>('/calls/:id/end', create, (req) => calls.endCall(ctxOf(req), req.currentUser!, req.params.id, z.object({ result: z.string().optional().nullable() }).parse(req.body ?? {}).result));
  app.post<Id>('/conversations/:id/call', create, (req) => calls.startCall(ctxOf(req), req.currentUser!, req.params.id, z.object({ sdp: z.string().default('') }).parse(req.body ?? {}).sdp));
  app.post<Id>('/conversations/:id/call-consent', { preHandler: app.guard('communication.edit') }, (req) => calls.setConsent(ctxOf(req), req.currentUser!, req.params.id, z.object({ granted: z.boolean() }).parse(req.body).granted));
  app.post('/calls/simulate-incoming', { preHandler: app.guard('backoffice.edit') }, (req) => calls.simulateIncoming(z.object({ from: z.string().min(6) }).parse(req.body).from));

  // ── Números WhatsApp por departamento ──
  app.get('/departments', view, () => listDepartments());
  /** ?mine=1: só os números que o utilizador pode usar (administrador: todos; restantes: os do seu departamento, activos). */
  app.get<{ Querystring: { mine?: string } }>('/whatsapp-accounts', view, (req) => {
    const u = req.currentUser!;
    const mine = req.query.mine === '1' && !u.isAdmin;
    if (mine && !u.department) return [];
    return prisma.whatsAppAccount.findMany({
      where: mine ? { active: true, department: { equals: u.department!, mode: 'insensitive' } } : req.query.mine === '1' ? { active: true } : {},
      select: accountPublic,
      orderBy: [{ department: 'asc' }, { name: 'asc' }],
    });
  });
  app.post('/whatsapp-accounts', cfg, async (req) => {
    const d = whatsappAccountSchema.parse(req.body);
    if (!d.accessToken) throw new AppError(400, 'TOKEN_REQUIRED', 'Token de acesso obrigatório');
    const a = await prisma.whatsAppAccount.create({ data: { ...d, accessToken: d.accessToken }, select: accountPublic });
    await audit(ctxOf(req), { entity: 'WhatsAppAccount', entityId: a.id, action: 'create', after: a });
    return a;
  });
  app.patch<Id>('/whatsapp-accounts/:id', cfg, async (req) => {
    const before = await prisma.whatsAppAccount.findUnique({ where: { id: req.params.id }, select: accountPublic });
    if (!before) throw notFound('Número WhatsApp');
    const d = whatsappAccountSchema.partial().parse(req.body);
    const after = await prisma.whatsAppAccount.update({ where: { id: before.id }, data: d, select: accountPublic });
    await audit(ctxOf(req), { entity: 'WhatsAppAccount', entityId: before.id, action: d.accessToken ? 'update+token' : 'update', before, after });
    return after;
  });

  // ── Contas de email por departamento ──
  const withPass = <T extends { smtpPass: string | null; imapPass: string | null }>({ smtpPass, imapPass, ...a }: T) => ({ ...a, hasPassword: !!smtpPass, hasImapPassword: !!imapPass });
  const secret = { smtpPass: true, imapPass: true } as const;
  const checkImap = (d: { imapEnabled?: boolean; imapHost?: string | null }, current?: { imapHost: string | null }) => {
    if (d.imapEnabled && !(d.imapHost ?? current?.imapHost)) throw new AppError(400, 'IMAP_HOST_REQUIRED', 'Indique o servidor IMAP para receber emails');
  };
  /** ?mine=1: só as contas que o utilizador pode usar (administrador: todas as activas; restantes: as do seu departamento). */
  app.get<{ Querystring: { mine?: string } }>('/email-accounts', view, async (req) => {
    const u = req.currentUser!;
    const mine = req.query.mine === '1';
    if (mine && !u.isAdmin && !u.department) return [];
    const rows = await prisma.emailAccount.findMany({
      where: mine ? { active: true, ...(!u.isAdmin && { department: { equals: u.department!, mode: 'insensitive' as const } }) } : {},
      select: { ...emailAccountPublic, ...secret },
      orderBy: [{ department: 'asc' }, { name: 'asc' }],
    });
    return rows.map(withPass);
  });
  /** Só uma conta do sistema: marcar uma desmarca as outras. */
  const clearOtherDefaults = (id: string) => prisma.emailAccount.updateMany({ where: { id: { not: id }, isDefault: true }, data: { isDefault: false } });
  app.post('/email-accounts', cfg, async (req) => {
    const d = emailAccountSchema.parse(req.body);
    if (await prisma.emailAccount.findUnique({ where: { fromEmail: d.fromEmail } })) throw new AppError(409, 'EMAIL_EXISTS', 'Já existe uma conta com este email');
    checkImap(d);
    const a = await prisma.emailAccount.create({ data: { ...d, smtpPass: d.smtpPass ?? null, imapPass: d.imapPass ?? null }, select: { ...emailAccountPublic, ...secret } });
    if (a.isDefault) await clearOtherDefaults(a.id);
    await audit(ctxOf(req), { entity: 'EmailAccount', entityId: a.id, action: 'create', after: withPass(a) });
    return withPass(a);
  });
  app.patch<Id>('/email-accounts/:id', cfg, async (req) => {
    const before = await prisma.emailAccount.findUnique({ where: { id: req.params.id }, select: { ...emailAccountPublic, ...secret } });
    if (!before) throw notFound('Conta de email');
    const d = emailAccountSchema.partial().parse(req.body);
    if (d.fromEmail && d.fromEmail !== before.fromEmail && (await prisma.emailAccount.findUnique({ where: { fromEmail: d.fromEmail } }))) throw new AppError(409, 'EMAIL_EXISTS', 'Já existe uma conta com este email');
    checkImap(d, before);
    // mudar o servidor/conta IMAP recomeça a leitura (últimos 7 dias); qualquer mudança limpa o erro para nova tentativa
    const mailboxChanged = (d.imapHost !== undefined && d.imapHost !== before.imapHost) || (d.imapUser !== undefined && d.imapUser !== before.imapUser) || (d.imapPort !== undefined && d.imapPort !== before.imapPort);
    const after = await prisma.emailAccount.update({ where: { id: before.id }, data: { ...d, imapError: null, ...(mailboxChanged && { imapUidValidity: null, imapLastUid: null }) }, select: { ...emailAccountPublic, ...secret } });
    if (after.isDefault) await clearOtherDefaults(after.id);
    await audit(ctxOf(req), { entity: 'EmailAccount', entityId: before.id, action: d.smtpPass || d.imapPass ? 'update+password' : 'update', before: withPass(before), after: withPass(after) });
    return withPass(after);
  });
  /** Envia um email de teste pela conta (liga ao SMTP agora; o erro do servidor volta tal como vem). */
  app.post<Id>('/email-accounts/:id/test', cfg, async (req) => {
    const a = await prisma.emailAccount.findUnique({ where: { id: req.params.id } });
    if (!a) throw notFound('Conta de email');
    const { to } = emailTestSchema.parse(req.body);
    try {
      await testAccount(a, to);
    } catch (err) {
      throw new AppError(502, 'SMTP_FAILED', `Falhou: ${err instanceof Error ? err.message : String(err)}`);
    }
    await audit(ctxOf(req), { entity: 'EmailAccount', entityId: a.id, action: 'test', after: { to } });
    return { ok: true };
  });

  /** Testa a receção (IMAP): entra na caixa e devolve quantos emails há na INBOX. Não lê nem marca nada. */
  app.post<Id>('/email-accounts/:id/test-imap', cfg, async (req) => {
    const a = await prisma.emailAccount.findUnique({ where: { id: req.params.id } });
    if (!a) throw notFound('Conta de email');
    if (!a.imapHost) throw new AppError(400, 'IMAP_HOST_REQUIRED', 'Indique o servidor IMAP na conta');
    let r: { messages: number };
    try {
      r = await testImap(a);
    } catch (err) {
      const e = err as { responseText?: string; message?: string };
      throw new AppError(502, 'IMAP_FAILED', `Falhou: ${e.responseText || e.message || String(err)}`);
    }
    await audit(ctxOf(req), { entity: 'EmailAccount', entityId: a.id, action: 'test-imap', after: r });
    return { ok: true, ...r };
  });

  // ── Templates e automações (backoffice) ──
  app.get('/templates', view, () => prisma.messageTemplate.findMany({ orderBy: { name: 'asc' } }));
  app.post('/templates', cfg, async (req) => {
    const t = await prisma.messageTemplate.create({ data: templateSchema.parse(req.body) });
    await audit(ctxOf(req), { entity: 'MessageTemplate', entityId: t.id, action: 'create', after: t });
    return t;
  });
  app.patch<Id>('/templates/:id', cfg, async (req) => {
    const before = await prisma.messageTemplate.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound('Template');
    const after = await prisma.messageTemplate.update({ where: { id: before.id }, data: templateSchema.partial().parse(req.body) });
    await audit(ctxOf(req), { entity: 'MessageTemplate', entityId: before.id, action: 'update', before, after });
    return after;
  });
  app.get('/automations', { preHandler: app.guard('backoffice.view') }, () => prisma.automation.findMany({ include: { template: { select: { name: true } }, account: { select: { id: true, name: true, department: true } }, emailAccount: { select: { id: true, name: true, department: true } } }, orderBy: { name: 'asc' } }));
  app.post('/automations', cfg, async (req) => {
    const a = await prisma.automation.create({ data: automationSchema.parse(req.body) });
    await audit(ctxOf(req), { entity: 'Automation', entityId: a.id, action: 'create', after: a });
    return a;
  });
  app.patch<Id>('/automations/:id', cfg, async (req) => {
    const before = await prisma.automation.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound('Automação');
    const after = await prisma.automation.update({ where: { id: before.id }, data: automationSchema.partial().parse(req.body) });
    await audit(ctxOf(req), { entity: 'Automation', entityId: before.id, action: 'update', before, after });
    return after;
  });

  /**
   * Sandbox: simula uma mensagem recebida construindo o mesmo payload do webhook Meta e
   * processando-o pelo mesmo código (match de cliente, lead, conversa, timeline, notificação).
   */
  app.post('/simulate-inbound', { preHandler: app.guard('backoffice.edit') }, async (req) => {
    if (!(await comms.sandbox())) throw new AppError(409, 'NOT_SANDBOX', 'Disponível apenas em modo sandbox');
    const d = simulateInboundSchema.parse(req.body);
    const flag = { WHATSAPP: 'meta.whatsapp', MESSENGER: 'meta.messenger', INSTAGRAM: 'meta.instagram' }[d.channel];
    if (!(await isEnabled(flag))) throw new AppError(409, 'CHANNEL_DISABLED', 'Active o canal em Configurações → Funcionalidades');
    const id = `sim.${randomBytes(8).toString('hex')}`;
    const acc = d.channel === 'WHATSAPP' && d.accountId ? await prisma.whatsAppAccount.findUnique({ where: { id: d.accountId } }) : null;
    const payload =
      d.channel === 'WHATSAPP'
        ? { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { ...(acc && { metadata: { phone_number_id: acc.phoneNumberId } }), contacts: [{ wa_id: normalizePhone(d.from), profile: { name: d.name } }], messages: [{ from: normalizePhone(d.from), id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: d.text } }] } }] }] }
        : { object: d.channel === 'MESSENGER' ? 'page' : 'instagram', entry: [{ messaging: [{ sender: { id: d.from }, timestamp: Date.now(), message: { mid: id, text: d.text } }] }] };
    await audit(ctxOf(req), { entity: 'Conversation', action: 'simulate_inbound', after: d });
    return comms.processInbound(payload);
  });

}
