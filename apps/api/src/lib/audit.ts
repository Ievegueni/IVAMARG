import type { Prisma } from '@prisma/client';
import { formatKz } from '@ivamarg/shared';
import type { FastifyRequest } from 'fastify';
import { prisma } from './prisma';

export type Ctx = { userId?: string; ip?: string };
export const ctxOf = (req: FastifyRequest): Ctx => ({ userId: req.currentUser?.id, ip: req.ip });

const SECRET_FIELDS = new Set(['passwordHash', 'resetTokenHash', 'tokenHash']);

function snapshot(v: unknown) {
  if (v == null) return undefined;
  return JSON.parse(JSON.stringify(v, (k, val) => (SECRET_FIELDS.has(k) ? undefined : val)));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;
const kz = (v?: number) => (v ? formatKz(v) : undefined);
/**
 * Registos novos que geram aviso no sino e no menu (sem email) a quem tem a permissão, excepto quem lançou.
 * O link decide o item do menu / separador onde aparece o contador.
 */
const NEW_RECORD: Record<string, { perm: string; title: (a: Row) => string; body?: (a: Row) => string | undefined; link: (a: Row, id: string) => string; skip?: (a: Row) => boolean }> = {
  Client: { perm: 'clients.viewAll', title: (a) => `Novo cliente: ${a.name}`, link: (_, id) => `/clientes/${id}` },
  Opportunity: { perm: 'pipeline.viewAll', title: (a) => `Nova oportunidade: ${a.title}`, link: () => '/pipeline' },
  Contract: { perm: 'pipeline.viewAll', title: (a) => `Novo contrato ${a.number}: ${a.title}`, link: () => '/contratos' },
  Order: { perm: 'production.edit', title: (a) => `Nova encomenda ${a.number}`, body: (a) => kz(a.total), link: (_, id) => `/encomendas/${id}` },
  ProductionOrder: { perm: 'production.edit', title: (a) => `Nova ordem de produção ${a.number}`, link: (_, id) => `/producao/ops/${id}` },
  Purchase: { perm: 'stock.edit', title: (a) => `Nova compra ${a.number}`, body: (a) => kz(a.total), link: (_, id) => `/stock/compras/${id}` },
  Asset: { perm: 'stock.edit', title: (a) => `Novo bem ${a.number}: ${a.name}`, link: () => '/stock/bens' },
  InventoryCount: { perm: 'stock.approve', title: () => 'Novo inventário', link: (_, id) => `/stock/inventarios/${id}` },
  Receivable: { perm: 'finance.viewAll', title: (a) => `Nova conta a receber: ${a.description}`, body: (a) => kz(a.amount), link: () => '/financeiro?tab=receivables' },
  Payable: { perm: 'finance.viewAll', title: (a) => `Nova dívida a ${a.kind === 'PROVIDER' ? 'prestador' : 'fornecedor'}: ${a.description}`, body: (a) => kz(a.amount), link: (a) => `/financeiro?tab=${a.kind === 'PROVIDER' ? 'providers' : 'payables'}` },
  // Despesa pendente já avisa os aprovadores (finance/routes.ts).
  FinancialEntry: {
    perm: 'finance.viewAll',
    skip: (a) => a.status === 'PENDING',
    title: (a) => `${a.type === 'INCOME' ? 'Nova receita' : a.nature === 'FIXED' ? 'Nova despesa fixa' : a.nature === 'VARIABLE' ? 'Nova despesa variável' : 'Nova despesa'}: ${a.description}`,
    body: (a) => kz(a.amount),
    link: (a) => `/financeiro?tab=${a.nature ? 'expenses' : 'entries'}`,
  },
  Investment: { perm: 'finance.viewAll', title: (a) => `Novo investimento ${a.number}: ${a.description}`, body: (a) => kz(a.total), link: () => '/financeiro?tab=investments' },
  Employee: { perm: 'hr.edit', title: (a) => `Novo trabalhador: ${a.name}`, link: (_, id) => `/rh/trabalhadores/${id}` },
  Leave: { perm: 'hr.approve', title: () => 'Novo pedido de férias/ausência', link: () => '/rh/ferias' },
  SalaryLoan: { perm: 'hr.approve', title: (a) => `Novo ${a.kind === 'LOAN' ? 'empréstimo' : 'vale'}`, body: (a) => kz(a.amount), link: () => '/rh/vales' },
};

async function notifyNewRecord(ctx: Ctx, entity: string, id: string, after: Row, db: Prisma.TransactionClient) {
  const cfg = NEW_RECORD[entity];
  if (!cfg || cfg.skip?.(after)) return;
  const users = await db.user.findMany({ where: { active: true, id: { not: ctx.userId }, role: { OR: [{ isAdmin: true }, { permissions: { has: cfg.perm } }] } }, select: { id: true } });
  if (!users.length) return;
  const by = ctx.userId ? (await db.user.findUnique({ where: { id: ctx.userId }, select: { name: true } }))?.name : undefined;
  const body = [cfg.body?.(after), by && `por ${by}`].filter(Boolean).join(' · ') || undefined;
  await db.notification.createMany({ data: users.map((u) => ({ userId: u.id, title: cfg.title(after), body, link: cfg.link(after, id) })) });
}

export async function audit(
  ctx: Ctx,
  e: { entity: string; entityId?: string; action: string; before?: unknown; after?: unknown },
  db: Prisma.TransactionClient = prisma,
) {
  if (e.action === 'create' && e.entityId) await notifyNewRecord(ctx, e.entity, e.entityId, e.after ?? {}, db);
  return db.auditLog.create({
    data: {
      userId: ctx.userId,
      ip: ctx.ip,
      entity: e.entity,
      entityId: e.entityId,
      action: e.action,
      before: snapshot(e.before),
      after: snapshot(e.after),
    },
  });
}
