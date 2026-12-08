import type { Channel } from '@ivamarg/shared';
import type { Prisma } from '@prisma/client';
import { envCreds, type WaCreds } from '../../integrations/meta';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import type { PublicUser } from '../users/service';

// WhatsApp por departamento: cada departamento tem o seu número (conta Cloud API).
// Conversas com accountId só são vistas por administradores e por utilizadores desse departamento.
// accountId null = canais sem departamento (Messenger, Instagram, SMS, email) ou o número antigo do .env.
// Email por departamento: o mesmo princípio com emailAccountId (EmailAccount). Sem conta = conta do sistema.

/** Campos públicos (o token nunca sai pela API). */
export const accountPublic = { id: true, name: true, department: true, phoneNumberId: true, displayPhone: true, active: true, createdAt: true, updatedAt: true } as const;
/** Campos públicos da conta de email (as palavras-passe nunca saem; hasPassword/hasImapPassword calculam-se à parte). */
export const emailAccountPublic = { id: true, name: true, department: true, fromName: true, fromEmail: true, smtpHost: true, smtpPort: true, smtpUser: true, imapEnabled: true, imapHost: true, imapPort: true, imapUser: true, imapCheckedAt: true, imapError: true, isDefault: true, active: true, createdAt: true, updatedAt: true } as const;

const sameDept = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Filtro de conversas por departamento: administrador vê todas; os outros só as do seu departamento (e as sem número). */
export function departmentScope(u: PublicUser): Prisma.ConversationWhereInput {
  if (u.isAdmin) return {};
  const dept = u.department ? { department: { equals: u.department, mode: 'insensitive' as const } } : null;
  return { OR: [{ accountId: null, emailAccountId: null }, ...(dept ? [{ account: dept }, { emailAccount: dept }] : [])] };
}

export async function assertCanUseAccount(u: PublicUser, accountId: string) {
  const a = await prisma.whatsAppAccount.findUnique({ where: { id: accountId } });
  if (!a) throw notFound('Número WhatsApp');
  if (!u.isAdmin && !sameDept(a.department, u.department)) throw forbidden();
  return a;
}

/** Número por onde o utilizador inicia uma conversa WhatsApp: o escolhido, o único do seu departamento, ou o .env se não houver números. */
export async function pickAccountFor(u: PublicUser, accountId?: string | null) {
  if (accountId) return (await assertCanUseAccount(u, accountId)).id;
  const accounts = await prisma.whatsAppAccount.findMany({ where: { active: true } });
  if (!accounts.length) return null;
  const mine = accounts.filter((a) => u.isAdmin || sameDept(a.department, u.department));
  if (mine.length === 1) return mine[0].id;
  if (!mine.length) throw new AppError(403, 'NO_DEPARTMENT_NUMBER', 'Não há número WhatsApp do seu departamento');
  throw new AppError(400, 'ACCOUNT_REQUIRED', 'Escolha o número WhatsApp (departamento)');
}

/** Conta de email por onde o utilizador inicia uma conversa: a escolhida, a única do seu departamento, ou a do sistema. */
export async function pickEmailAccountFor(u: PublicUser, emailAccountId?: string | null) {
  if (emailAccountId) {
    const a = await prisma.emailAccount.findUnique({ where: { id: emailAccountId } });
    if (!a) throw notFound('Conta de email');
    if (!u.isAdmin && !sameDept(a.department, u.department)) throw forbidden();
    return a.id;
  }
  const accounts = await prisma.emailAccount.findMany({ where: { active: true } });
  const mine = accounts.filter((a) => sameDept(a.department, u.department));
  if (mine.length === 1) return mine[0].id;
  if (mine.length > 1) throw new AppError(400, 'EMAIL_ACCOUNT_REQUIRED', 'Escolha a conta de email (departamento)');
  return null; // sem conta do departamento: sai pela conta do sistema
}

/** Credenciais para enviar: as do número da conversa/automação, ou as do .env. */
export async function credsFor(accountId: string | null | undefined): Promise<WaCreds> {
  if (!accountId) return envCreds();
  const a = await prisma.whatsAppAccount.findUnique({ where: { id: accountId } });
  if (!a) throw new Error('Número WhatsApp não encontrado');
  if (!a.active) throw new Error(`Número WhatsApp ${a.name} desactivado`);
  return { phoneNumberId: a.phoneNumberId, accessToken: a.accessToken };
}

/** Número que recebeu a mensagem (metadata.phone_number_id do webhook). Desconhecido = null (número do .env). */
export async function accountIdByPhoneNumberId(phoneNumberId?: string) {
  if (!phoneNumberId) return null;
  return (await prisma.whatsAppAccount.findUnique({ where: { phoneNumberId }, select: { id: true } }))?.id ?? null;
}

/** Utilizadores (ids) que podem ver conversas deste número (ou conta de email): administradores ou do departamento. */
export async function filterByDepartment(userIds: string[], accountId: string | null, emailAccountId: string | null = null) {
  if ((!accountId && !emailAccountId) || !userIds.length) return userIds;
  const a = accountId
    ? await prisma.whatsAppAccount.findUnique({ where: { id: accountId } })
    : await prisma.emailAccount.findUnique({ where: { id: emailAccountId! } });
  if (!a) return userIds;
  const users = await prisma.user.findMany({ where: { id: { in: userIds } }, include: { role: true } });
  return users.filter((x) => x.role.isAdmin || sameDept(x.department, a.department)).map((x) => x.id);
}

type ConvKey = { channel: Channel; externalId: string; accountId: string | null; emailAccountId?: string | null };

/** Conversa de um contacto num número/conta; uma por (canal, contacto, número, conta de email). */
export async function findConversation(tx: Prisma.TransactionClient, k: ConvKey) {
  return tx.conversation.findFirst({ where: { channel: k.channel, externalId: k.externalId, accountId: k.accountId, emailAccountId: k.emailAccountId ?? null } });
}

export async function findOrCreateConversation(tx: Prisma.TransactionClient, k: ConvKey, create: Omit<Prisma.ConversationUncheckedCreateInput, 'channel' | 'externalId' | 'accountId' | 'emailAccountId'>, update: Prisma.ConversationUncheckedUpdateInput = {}) {
  const found = await findConversation(tx, k);
  if (found) return Object.keys(update).length ? tx.conversation.update({ where: { id: found.id }, data: update }) : found;
  return tx.conversation.create({ data: { ...create, channel: k.channel, externalId: k.externalId, accountId: k.accountId, emailAccountId: k.emailAccountId ?? null } });
}

/** Departamentos conhecidos: fichas de RH, números WhatsApp e utilizadores. */
export async function listDepartments() {
  const [emp, acc, usr, mail] = await Promise.all([
    prisma.employee.findMany({ where: { deletedAt: null, department: { not: null } }, select: { department: true }, distinct: ['department'] }),
    prisma.whatsAppAccount.findMany({ select: { department: true }, distinct: ['department'] }),
    prisma.user.findMany({ where: { department: { not: null } }, select: { department: true }, distinct: ['department'] }),
    prisma.emailAccount.findMany({ select: { department: true }, distinct: ['department'] }),
  ]);
  const all = new Map<string, string>();
  for (const d of [...emp, ...acc, ...usr, ...mail].map((x) => x.department!.trim()).filter(Boolean)) if (!all.has(d.toLowerCase())) all.set(d.toLowerCase(), d);
  return [...all.values()].sort((a, b) => a.localeCompare(b, 'pt'));
}
