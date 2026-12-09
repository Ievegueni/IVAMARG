import { addPeriods, formatKz, investmentSchedule, receivableStatus, type budgetLineSchema, type investmentSchema, type ListQuery, type RECURRENCE } from '@ivamarg/shared';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { audit, type Ctx } from '../../lib/audit';
import { AppError, notFound } from '../../lib/errors';
import { notify, usersWithPermission } from '../../lib/notify';
import { pageArgs, pageResult } from '../../lib/pagination';
import { prisma } from '../../lib/prisma';
import { nextNumber } from '../../lib/sequence';

// ─── Despesas fixas ───

/**
 * Job diário: cada despesa fixa aprovada (a original) gera o pedido de cada período que chegou,
 * como "por aprovar". Datas contadas a partir da original (sem desvio no fim do mês); o índice
 * único (recurringFromId, date) torna o job idempotente. Para parar: tirar a periodicidade à original.
 */
export async function generateRecurringExpenses(today: Date) {
  const roots = await prisma.financialEntry.findMany({ where: { deletedAt: null, type: 'EXPENSE', recurrence: { not: null }, recurringFromId: null, status: 'APPROVED' } });
  const rows: Prisma.FinancialEntryCreateManyInput[] = [];
  for (const r of roots) {
    const last = (await prisma.financialEntry.findFirst({ where: { recurringFromId: r.id }, orderBy: { date: 'desc' }, select: { date: true } }))?.date ?? r.date;
    for (let n = 1; ; n++) {
      const date = addPeriods(r.date, r.recurrence as keyof typeof RECURRENCE, n);
      if (date > today) break;
      if (date <= last) continue;
      rows.push({
        type: 'EXPENSE', categoryId: r.categoryId, amount: r.amount, date, description: r.description, businessLineId: r.businessLineId, entity: r.entity, entityId: r.entityId,
        supplierId: r.supplierId, nature: 'FIXED', department: r.department, recurringFromId: r.id, status: 'PENDING', createdById: r.createdById,
      });
    }
  }
  const { count } = await prisma.financialEntry.createMany({ data: rows, skipDuplicates: true });
  if (count)
    await notify(await usersWithPermission('finance.approve'), { title: `${count} despesa(s) fixa(s) para aprovar`, body: `Total ${formatKz(rows.reduce((s, r) => s + r.amount, 0))}`, link: '/financeiro?tab=expenses&pendentes=1' });
  return { created: count };
}

// ─── Investimentos ───

type Inv = Prisma.InvestmentGetPayload<{ include: { payables: true } }>;
const schedule = (i: Pick<Inv, 'total' | 'downPayment' | 'interestRate' | 'installments' | 'date' | 'firstDueDate'>) => investmentSchedule({ ...i, interestRate: Number(i.interestRate) });

/** Totais e estado: planeado usa o plano calculado; confirmado usa as dívidas (entrada + prestações). */
function summary(i: Inv) {
  const plan = schedule(i);
  const payables = i.payables.filter((p) => !p.deletedAt);
  const toPay = i.status === 'PLANNED' ? plan.reduce((s, r) => s + r.amount, 0) : payables.reduce((s, p) => s + p.amount, 0);
  const paid = payables.reduce((s, p) => s + p.paid, 0);
  const next = payables.filter((p) => p.paid < p.amount).sort((a, b) => +a.dueDate! - +b.dueDate!)[0];
  return {
    ...i,
    interestRate: Number(i.interestRate),
    payables: undefined,
    toPay,
    interest: plan.reduce((s, r) => s + r.interest, 0),
    paid,
    balance: toPay - paid,
    status: i.status === 'ACTIVE' && paid >= toPay ? 'PAID' : i.status,
    nextDue: next ? { dueDate: next.dueDate, amount: next.amount - next.paid, overdue: receivableStatus(next) === 'OVERDUE' } : null,
  };
}

export async function listInvestments(q: ListQuery & { status?: string; year?: number }) {
  const where: Prisma.InvestmentWhereInput = {
    deletedAt: null,
    ...(q.status === 'PLANNED' && { status: 'PLANNED' }),
    ...(q.status === 'ACTIVE' && { status: 'ACTIVE' }),
    ...(q.year && { date: { gte: new Date(Date.UTC(q.year, 0, 1)), lt: new Date(Date.UTC(q.year + 1, 0, 1)) } }),
    ...(q.search && { OR: [{ description: { contains: q.search, mode: 'insensitive' } }, { number: { contains: q.search, mode: 'insensitive' } }] }),
  };
  const [items, total] = await Promise.all([
    prisma.investment.findMany({ where, include: { payables: true, supplier: { select: { id: true, name: true, kind: true } }, category: { select: { name: true } } }, ...pageArgs(q, ['date', 'total', 'number'], { date: 'desc' }) }),
    prisma.investment.count({ where }),
  ]);
  return pageResult(items.map(summary), total, q);
}

export async function getInvestment(id: string) {
  const i = await prisma.investment.findFirst({ where: { id, deletedAt: null }, include: { payables: { where: { deletedAt: null }, orderBy: [{ dueDate: 'asc' }, { description: 'asc' }] }, supplier: { select: { id: true, name: true, kind: true } }, category: { select: { name: true } } } });
  if (!i) throw notFound('Investimento');
  // Dívidas criadas na confirmação, pela ordem do plano (não são editáveis).
  return { ...summary(i), schedule: schedule(i).map((r, k) => ({ ...r, paid: i.payables[k]?.paid ?? 0, payableId: i.payables[k]?.id ?? null })) };
}

export async function saveInvestment(ctx: Ctx, d: z.output<typeof investmentSchema>, id?: string) {
  const cat = await prisma.entryCategory.findFirst({ where: { id: d.categoryId, type: 'EXPENSE' } });
  if (!cat) throw new AppError(400, 'INVALID_CATEGORY', 'Categoria de despesa inválida');
  if (id) {
    const before = await prisma.investment.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw notFound('Investimento');
    if (before.status !== 'PLANNED') throw new AppError(409, 'INVALID_STATE', 'Investimento já confirmado: altere as prestações em Fornecedores e prestadores');
    const after = await prisma.investment.update({ where: { id }, data: d });
    await audit(ctx, { entity: 'Investment', entityId: id, action: 'update', before, after });
    return getInvestment(id);
  }
  const i = await prisma.$transaction(async (tx) => tx.investment.create({ data: { ...d, number: await nextNumber(tx, 'INV'), createdById: ctx.userId } }));
  await audit(ctx, { entity: 'Investment', entityId: i.id, action: 'create', after: i });
  return getInvestment(i.id);
}

/** Confirmar a aquisição: cria uma dívida ao fornecedor por pagamento (entrada + prestações com juros). */
export async function confirmInvestment(ctx: Ctx, id: string) {
  return prisma.$transaction(async (tx) => {
    const i = await tx.investment.findFirst({ where: { id, deletedAt: null } });
    if (!i) throw notFound('Investimento');
    if (i.status !== 'PLANNED') throw new AppError(409, 'INVALID_STATE', 'Investimento já confirmado');
    const rows = schedule(i);
    const sup = await tx.supplier.findUnique({ where: { id: i.supplierId }, select: { kind: true } });
    await tx.payable.createMany({
      data: rows.map((r) => ({
        kind: sup?.kind === 'PROVIDER' ? 'PROVIDER' : 'SUPPLIER',
        supplierId: i.supplierId, categoryId: i.categoryId, businessLineId: i.businessLineId, investmentId: i.id, amount: r.amount, date: i.date, dueDate: r.dueDate, createdById: ctx.userId,
        description: `${i.number} ${i.description} - ${r.n === 0 ? 'Entrada' : `Prestação ${r.n}/${i.installments}`}`,
      })),
    });
    const after = await tx.investment.update({ where: { id }, data: { status: 'ACTIVE' } });
    await audit(ctx, { entity: 'Investment', entityId: id, action: 'confirm', before: i, after: { ...after, payables: rows.length } }, tx);
    return { payables: rows.length };
  });
}

/** Eliminar (engano / desistência): só sem pagamentos; as dívidas ainda por pagar saem com ele. */
export async function deleteInvestment(ctx: Ctx, id: string) {
  const i = await prisma.investment.findFirst({ where: { id, deletedAt: null }, include: { payables: { where: { deletedAt: null } } } });
  if (!i) throw notFound('Investimento');
  if (i.payables.some((p) => p.paid > 0)) throw new AppError(409, 'HAS_PAYMENTS', 'Já há pagamentos deste investimento: anule-os primeiro');
  const now = new Date();
  await prisma.$transaction([
    prisma.payable.updateMany({ where: { investmentId: id, deletedAt: null }, data: { deletedAt: now } }),
    prisma.investment.update({ where: { id }, data: { deletedAt: now } }),
  ]);
  await audit(ctx, { entity: 'Investment', entityId: id, action: 'delete', before: i });
}

/** Plano anual de investimento: o que cada investimento (planeado ou em pagamento) custa em cada mês do ano. */
export async function investmentPlan(year: number) {
  const items = await prisma.investment.findMany({ where: { deletedAt: null }, include: { payables: true, supplier: { select: { name: true } } }, orderBy: { date: 'asc' } });
  const rows = items
    .map((i) => {
      const months = Array<number>(12).fill(0);
      const due = i.status === 'PLANNED' ? schedule(i) : i.payables.filter((p) => !p.deletedAt).map((p) => ({ dueDate: p.dueDate!, amount: p.amount }));
      for (const r of due) if (r.dueDate.getUTCFullYear() === year) months[r.dueDate.getUTCMonth()] += r.amount;
      const s = summary(i);
      return { id: i.id, number: i.number, description: i.description, supplier: i.supplier.name, status: s.status, total: i.total, months, year: months.reduce((a, b) => a + b, 0) };
    })
    .filter((r) => r.year > 0);
  return { rows, months: Array.from({ length: 12 }, (_, m) => rows.reduce((s, r) => s + r.months[m], 0)) };
}

// ─── Previsão anual (receitas por linha de negócio = metas; despesas por categoria) ───

export async function budget(year: number, type: 'INCOME' | 'EXPENSE') {
  const refs = type === 'INCOME'
    ? await prisma.businessLine.findMany({ where: { active: true }, orderBy: { order: 'asc' }, select: { id: true, name: true } })
    : await prisma.entryCategory.findMany({ where: { type: 'EXPENSE', active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
  const lines = await prisma.budgetLine.findMany({ where: { year, type } });
  const col = Prisma.raw(type === 'INCOME' ? '"businessLineId"' : '"categoryId"'); // coluna fixa (não vem do pedido)
  const actual = await prisma.$queryRaw<{ ref: string | null; m: number; total: number }[]>`
    SELECT ${col} AS ref, EXTRACT(MONTH FROM date)::int AS m, SUM(amount)::int AS total FROM "FinancialEntry"
    WHERE "deletedAt" IS NULL AND status = 'APPROVED' AND type = ${type} AND date >= ${new Date(Date.UTC(year, 0, 1))} AND date < ${new Date(Date.UTC(year + 1, 0, 1))}
    GROUP BY 1, 2`;
  const real = (ref: string | null) => Array.from({ length: 12 }, (_, m) => actual.find((a) => a.ref === ref && a.m === m + 1)?.total ?? 0);
  const rows = refs.map((r) => ({ refId: r.id, name: r.name, months: lines.find((l) => l.refId === r.id)?.months ?? Array<number>(12).fill(0), actual: real(r.id) }));
  // Receitas sem linha de negócio (ex.: outras receitas) aparecem no real, sem meta.
  const known = new Set(refs.map((r) => r.id));
  const other = Array.from({ length: 12 }, (_, m) => actual.filter((a) => !known.has(a.ref ?? '') && a.m === m + 1).reduce((s, a) => s + a.total, 0));
  if (other.some(Boolean)) rows.push({ refId: '', name: type === 'INCOME' ? 'Sem linha de negócio' : 'Outras categorias', months: Array<number>(12).fill(0), actual: other });
  return { year, type, rows };
}

export async function saveBudgetLine(ctx: Ctx, d: z.output<typeof budgetLineSchema>) {
  const key = { year: d.year, type: d.type, refId: d.refId };
  const before = await prisma.budgetLine.findUnique({ where: { year_type_refId: key } });
  const after = await prisma.budgetLine.upsert({ where: { year_type_refId: key }, create: { ...key, months: d.months }, update: { months: d.months } });
  await audit(ctx, { entity: 'BudgetLine', entityId: after.id, action: before ? 'update' : 'create', before, after });
  return after;
}
