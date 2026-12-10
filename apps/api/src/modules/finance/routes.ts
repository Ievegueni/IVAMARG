import { formatKz, hasPermission, budgetLineSchema, commissionRuleSchema, entrySchema, investmentSchema, listQuerySchema, payableSchema, paymentSchema, periodSchema, receivableSchema, supplierSchema } from '@ivamarg/shared';
import type { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, ctxOf } from '../../lib/audit';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { notify, usersWithPermission } from '../../lib/notify';
import { getSetting } from '../../lib/settings';
import { pageArgs, pageResult } from '../../lib/pagination';
import { prisma } from '../../lib/prisma';
import { seesAll } from '../../lib/scope';
import { getClient } from '../clients/service';
import * as plan from './planning';
import * as fin from './service';

type Id = { Params: { id: string } };

export async function financeRoutes(app: FastifyInstance) {
  const view = { preHandler: app.guard('finance.view') };
  const create = { preHandler: app.guard('finance.create') };
  const all = { preHandler: app.guard('finance.viewAll') };

  // ── Contas a receber ──
  app.get('/receivables', view, (req) => fin.listReceivables(req.currentUser!, listQuerySchema.extend({ clientId: z.string().optional(), status: z.string().optional() }).parse(req.query)));
  app.get<Id>('/receivables/:id', view, (req) => fin.getReceivable(req.currentUser!, req.params.id));
  app.post('/receivables', create, async (req) => {
    const d = receivableSchema.parse(req.body);
    await getClient(req.currentUser!, d.clientId);
    const r = await prisma.receivable.create({ data: { ...d, createdById: req.currentUser!.id } });
    await audit(ctxOf(req), { entity: 'Receivable', entityId: r.id, action: 'create', after: r });
    return r;
  });
  app.post<Id>('/receivables/:id/payments', create, (req) => fin.registerPayment(ctxOf(req), req.currentUser!, req.params.id, paymentSchema.parse(req.body)));
  app.post<Id>('/payments/:id/cancel', { preHandler: app.guard('finance.delete') }, (req) => fin.cancelPayment(ctxOf(req), req.params.id));

  // ── Fornecedores / prestadores de serviço: compras e dívidas ──
  app.get('/suppliers', all, (req) => fin.listSuppliers(listQuerySchema.extend({ kind: z.string().optional() }).parse(req.query)));
  app.post('/suppliers', create, async (req) => {
    const s = await prisma.supplier.create({ data: { ...supplierSchema.parse(req.body), createdById: req.currentUser!.id } });
    await audit(ctxOf(req), { entity: 'Supplier', entityId: s.id, action: 'create', after: s });
    return s;
  });
  app.patch<Id>('/suppliers/:id', { preHandler: app.guard('finance.edit') }, async (req) => {
    const before = await prisma.supplier.findFirst({ where: { id: req.params.id, deletedAt: null } });
    if (!before) throw notFound('Fornecedor');
    const after = await prisma.supplier.update({ where: { id: before.id }, data: supplierSchema.partial().parse(req.body) });
    if (after.kind !== before.kind) await fin.syncPayableKinds(after.id, after.kind);
    await audit(ctxOf(req), { entity: 'Supplier', entityId: before.id, action: 'update', before, after });
    return after;
  });
  app.get('/payables', all, (req) => fin.listPayables(listQuerySchema.extend({ supplierId: z.string().optional(), status: z.string().optional(), kind: z.string().optional() }).parse(req.query)));
  app.get<Id>('/payables/:id', all, (req) => fin.getPayable(req.params.id));
  app.post('/payables', create, (req) => fin.createPayable(ctxOf(req), payableSchema.parse(req.body)));
  app.delete<Id>('/payables/:id', { preHandler: app.guard('finance.delete') }, async (req) => {
    await fin.deletePayable(ctxOf(req), req.params.id);
    return { ok: true };
  });
  app.post<Id>('/payables/:id/payments', create, (req) => fin.paySupplier(ctxOf(req), req.params.id, paymentSchema.parse(req.body)));
  app.post<Id>('/supplier-payments/:id/cancel', { preHandler: app.guard('finance.delete') }, (req) => fin.cancelSupplierPayment(ctxOf(req), req.params.id));

  // ── Receitas e despesas ──
  // Sem "Ver todos": só os pedidos de despesa que o próprio fez (responsável de departamento).
  app.get('/entries', view, async (req) => {
    if (!seesAll(req.currentUser!, 'finance') && !hasPermission(req.currentUser!, 'finance.create')) throw forbidden();
    const q = listQuerySchema.extend({ type: z.string().optional(), status: z.string().optional(), categoryId: z.string().optional(), businessLineId: z.string().optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional(), entity: z.string().optional(), entityId: z.string().optional(), nature: z.string().optional(), department: z.string().optional() }).parse(req.query);
    const where: Prisma.FinancialEntryWhereInput = {
      deletedAt: null,
      ...(!seesAll(req.currentUser!, 'finance') && { createdById: req.currentUser!.id, type: 'EXPENSE' }),
      ...(q.nature && { nature: q.nature }),
      ...(q.department && { department: q.department }),
      ...(q.type && { type: q.type }),
      ...(q.status && { status: q.status }),
      ...(q.categoryId && { categoryId: q.categoryId }),
      ...(q.businessLineId && { businessLineId: q.businessLineId }),
      ...(q.entity && q.entityId && { entity: q.entity, entityId: q.entityId }),
      ...((q.from || q.to) && { date: { gte: q.from, lte: q.to } }),
      ...(q.search && { description: { contains: q.search, mode: 'insensitive' } }),
    };
    const [items, total, byType] = await Promise.all([
      prisma.financialEntry.findMany({ where, include: { category: { select: { name: true } } }, ...pageArgs(q, ['date', 'amount'], { date: 'desc' }) }),
      prisma.financialEntry.count({ where }),
      prisma.financialEntry.groupBy({ by: ['type', 'nature', 'status'], where: { ...where, status: { in: ['APPROVED', 'PENDING'] } }, _sum: { amount: true } }),
    ]);
    const sum = (f: (b: (typeof byType)[number]) => boolean) => byType.filter(f).reduce((s, b) => s + (b._sum.amount ?? 0), 0);
    const ok = (t: string) => (b: (typeof byType)[number]) => b.type === t && b.status === 'APPROVED';
    return {
      ...pageResult(items, total, q),
      totals: {
        income: sum(ok('INCOME')), expense: sum(ok('EXPENSE')), net: sum(ok('INCOME')) - sum(ok('EXPENSE')),
        fixed: sum((b) => ok('EXPENSE')(b) && b.nature === 'FIXED'), variable: sum((b) => ok('EXPENSE')(b) && b.nature !== 'FIXED'), pending: sum((b) => b.status === 'PENDING'),
      },
    };
  });
  // Despesas manuais esperam aprovação (excepto abaixo do limite automático ou lançadas por quem aprova).
  app.post('/entries', create, async (req) => {
    const d = entrySchema.parse(req.body);
    const u = req.currentUser!;
    if (d.type === 'INCOME' && !seesAll(u, 'finance')) throw new AppError(403, 'FORBIDDEN', 'Só pode registar pedidos de despesa');
    if (d.type === 'EXPENSE') Object.assign(d, { nature: d.nature ?? 'VARIABLE', recurrence: d.nature === 'FIXED' ? d.recurrence : null });
    const auto = d.type !== 'EXPENSE' || hasPermission(u, 'finance.approve') || d.amount < (await getSetting('finance.expenseAutoApprove', 0));
    const e = await prisma.financialEntry.create({ data: { ...d, createdById: u.id, ...(auto ? d.type === 'EXPENSE' && { decidedById: u.id, decidedAt: new Date() } : { status: 'PENDING' }) }, include: { category: { select: { name: true } } } });
    await audit(ctxOf(req), { entity: 'FinancialEntry', entityId: e.id, action: 'create', after: e });
    if (e.status === 'PENDING')
      await notify((await usersWithPermission('finance.approve')).filter((id) => id !== u.id), { title: `Despesa para aprovar: ${formatKz(e.amount)}`, body: `${e.category.name} · ${e.description} (por ${u.name}${e.department ? `, ${e.department}` : ''})`, link: '/financeiro?tab=expenses&pendentes=1' });
    return e;
  });
  app.post<Id>('/entries/:id/decision', { preHandler: app.guard('finance.approve') }, async (req) => {
    const b = z.object({ status: z.enum(['APPROVED', 'REJECTED']), note: z.string().trim().optional().nullable().transform((v) => v || null) }).parse(req.body);
    if (b.status === 'REJECTED' && !b.note) throw new AppError(422, 'NOTE_REQUIRED', 'Indique o motivo da rejeição');
    const before = await prisma.financialEntry.findFirst({ where: { id: req.params.id, deletedAt: null } });
    if (!before) throw notFound('Despesa');
    if (before.status !== 'PENDING') throw new AppError(409, 'INVALID_STATE', 'Esta despesa já foi decidida');
    const after = await prisma.financialEntry.update({ where: { id: before.id }, data: { status: b.status, decisionNote: b.note, decidedById: req.currentUser!.id, decidedAt: new Date() } });
    await audit(ctxOf(req), { entity: 'FinancialEntry', entityId: before.id, action: b.status === 'APPROVED' ? 'approve' : 'reject', before, after });
    if (before.createdById && before.createdById !== req.currentUser!.id)
      await notify([before.createdById], { title: `Despesa ${b.status === 'APPROVED' ? 'aprovada' : 'rejeitada'}: ${formatKz(before.amount)}`, body: [before.description, b.note].filter(Boolean).join(' · '), link: '/financeiro?tab=expenses' });
    return after;
  });
  app.patch<Id>('/entries/:id', { preHandler: app.guard('finance.edit') }, async (req) => {
    const before = await prisma.financialEntry.findFirst({ where: { id: req.params.id, deletedAt: null, paymentId: null, supplierPaymentId: null, salaryPaymentId: null } });
    if (!before) throw notFound('Movimento (recebimentos e pagamentos a fornecedores editam-se no pagamento)');
    const after = await prisma.financialEntry.update({ where: { id: before.id }, data: entrySchema.partial().parse(req.body) });
    await audit(ctxOf(req), { entity: 'FinancialEntry', entityId: before.id, action: 'update', before, after });
    return after;
  });
  app.delete<Id>('/entries/:id', { preHandler: app.guard('finance.delete') }, async (req) => {
    const before = await prisma.financialEntry.findFirst({ where: { id: req.params.id, deletedAt: null, paymentId: null, supplierPaymentId: null, salaryPaymentId: null } });
    if (!before) throw notFound('Movimento');
    await prisma.financialEntry.update({ where: { id: before.id }, data: { deletedAt: new Date() } });
    await audit(ctxOf(req), { entity: 'FinancialEntry', entityId: before.id, action: 'delete', before });
    return { ok: true };
  });
  // Departamentos = os dos trabalhadores (RH).
  app.get('/departments', view, async () => (await prisma.employee.findMany({ where: { deletedAt: null, department: { not: null } }, distinct: ['department'], select: { department: true }, orderBy: { department: 'asc' } })).map((e) => e.department!));

  // ── Investimentos ──
  app.get('/investments', all, (req) => plan.listInvestments(listQuerySchema.extend({ status: z.string().optional(), year: z.coerce.number().int().optional() }).parse(req.query)));
  app.get<Id>('/investments/:id', all, (req) => plan.getInvestment(req.params.id));
  app.post('/investments', create, (req) => plan.saveInvestment(ctxOf(req), investmentSchema.parse(req.body)));
  app.put<Id>('/investments/:id', { preHandler: app.guard('finance.edit') }, (req) => plan.saveInvestment(ctxOf(req), investmentSchema.parse(req.body), req.params.id));
  app.post<Id>('/investments/:id/confirm', { preHandler: app.guard('finance.approve') }, (req) => plan.confirmInvestment(ctxOf(req), req.params.id));
  app.delete<Id>('/investments/:id', { preHandler: app.guard('finance.delete') }, async (req) => {
    await plan.deleteInvestment(ctxOf(req), req.params.id);
    return { ok: true };
  });
  app.get('/investment-plan', all, (req) => plan.investmentPlan(z.coerce.number().int().parse((req.query as { year?: string }).year)));

  // ── Previsão anual / metas ──
  app.get('/budget', all, (req) => {
    const q = z.object({ year: z.coerce.number().int(), type: z.enum(['INCOME', 'EXPENSE']) }).parse(req.query);
    return plan.budget(q.year, q.type);
  });
  app.put('/budget', { preHandler: app.guard('finance.edit') }, (req) => plan.saveBudgetLine(ctxOf(req), budgetLineSchema.parse(req.body)));

  app.get('/categories', view, () => prisma.entryCategory.findMany({ orderBy: [{ type: 'asc' }, { name: 'asc' }] }));
  app.post('/categories', { preHandler: app.guard('backoffice.edit') }, async (req) => {
    const d = z.object({ name: z.string().trim().min(2), type: z.enum(['INCOME', 'EXPENSE']) }).parse(req.body);
    // Recriar uma categoria desactivada volta a activá-la.
    const c = await prisma.entryCategory.upsert({ where: { name_type: d }, create: d, update: { active: true } });
    await audit(ctxOf(req), { entity: 'EntryCategory', entityId: c.id, action: 'create', after: c });
    return c;
  });
  // Categorias que o sistema procura pelo nome (salários, vales, recebimentos, compras).
  const systemCats = ['Salários', 'Adiantamentos a trabalhadores', 'Recebimentos de clientes', 'Matéria-prima', 'Outras despesas'];
  const editableCat = async (id: string) => {
    const c = await prisma.entryCategory.findUnique({ where: { id } });
    if (!c) throw new AppError(404, 'NOT_FOUND', 'Categoria não encontrada');
    if (systemCats.includes(c.name)) throw new AppError(409, 'SYSTEM_CATEGORY', `"${c.name}" é usada automaticamente pelo sistema e não pode ser alterada`);
    return c;
  };
  app.patch<Id>('/categories/:id', { preHandler: app.guard('backoffice.edit') }, async (req) => {
    const before = await editableCat(req.params.id);
    const name = z.object({ name: z.string().trim().min(2) }).parse(req.body).name;
    if (await prisma.entryCategory.findFirst({ where: { name, type: before.type, NOT: { id: before.id } } })) throw new AppError(409, 'DUPLICATE', 'Já existe uma categoria com esse nome');
    const c = await prisma.entryCategory.update({ where: { id: before.id }, data: { name } });
    await audit(ctxOf(req), { entity: 'EntryCategory', entityId: c.id, action: 'update', before, after: c });
    return c;
  });
  /** Sem movimentos: apaga. Com movimentos: desactiva (o histórico mantém a categoria). */
  app.delete<Id>('/categories/:id', { preHandler: app.guard('backoffice.edit') }, async (req) => {
    const c = await editableCat(req.params.id);
    const used = (await Promise.all([
      prisma.financialEntry.count({ where: { categoryId: c.id } }),
      prisma.payable.count({ where: { categoryId: c.id } }),
      prisma.investment.count({ where: { categoryId: c.id } }),
      prisma.budgetLine.count({ where: { type: c.type, refId: c.id } }),
    ])).some((n) => n > 0);
    if (used) await prisma.entryCategory.update({ where: { id: c.id }, data: { active: false } });
    else await prisma.entryCategory.delete({ where: { id: c.id } });
    await audit(ctxOf(req), { entity: 'EntryCategory', entityId: c.id, action: used ? 'deactivate' : 'delete', before: c });
    return { deleted: !used };
  });

  // ── Comissões ──
  app.get('/commission-rules', all, () => prisma.commissionRule.findMany({ orderBy: { name: 'asc' } }));
  app.post('/commission-rules', { preHandler: app.guard('backoffice.edit') }, async (req) => {
    const r = await prisma.commissionRule.create({ data: commissionRuleSchema.parse(req.body) });
    await audit(ctxOf(req), { entity: 'CommissionRule', entityId: r.id, action: 'create', after: r });
    return r;
  });
  app.patch<Id>('/commission-rules/:id', { preHandler: app.guard('backoffice.edit') }, async (req) => {
    const before = await prisma.commissionRule.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound('Regra');
    const after = await prisma.commissionRule.update({ where: { id: before.id }, data: commissionRuleSchema.partial().parse(req.body) });
    await audit(ctxOf(req), { entity: 'CommissionRule', entityId: before.id, action: 'update', before, after });
    return after;
  });
  app.get('/commissions', view, (req) => fin.listCommissions(req.currentUser!, z.object({ period: z.string().optional(), userId: z.string().optional(), status: z.string().optional() }).parse(req.query)));
  app.post('/commissions/calculate', { preHandler: app.guard('finance.edit') }, (req) => fin.calculateCommissions(ctxOf(req), periodSchema.parse((req.body as { period?: string })?.period)));
  app.post('/commissions/status', { preHandler: app.guard('finance.approve') }, (req) => {
    const b = z.object({ ids: z.array(z.string()).min(1), status: z.enum(['APPROVED', 'PAID']) }).parse(req.body);
    return fin.setCommissionStatus(ctxOf(req), b.ids, b.status);
  });

  // ── Painel financeiro ──
  app.get('/dashboard', all, async () => {
    const now = new Date();
    const open = await prisma.receivable.findMany({ where: { deletedAt: null } });
    const pending = open.filter((r) => r.paid < r.amount);
    const day = 86400000;
    const aging = { current: 0, d30: 0, d60: 0, d90: 0, over90: 0 };
    for (const r of pending) {
      const late = r.dueDate ? Math.floor((now.getTime() - r.dueDate.getTime()) / day) : -1;
      const bal = r.amount - r.paid;
      if (late < 1) aging.current += bal;
      else if (late <= 30) aging.d30 += bal;
      else if (late <= 60) aging.d60 += bal;
      else if (late <= 90) aging.d90 += bal;
      else aging.over90 += bal;
    }
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const month = await prisma.financialEntry.groupBy({ by: ['type'], where: { deletedAt: null, status: 'APPROVED', date: { gte: monthStart } }, _sum: { amount: true } });
    const payables = await prisma.payable.findMany({ where: { deletedAt: null, paid: { lt: prisma.payable.fields.amount } }, select: { amount: true, paid: true, dueDate: true, kind: true } });
    const owed = (kind: string, overdue: boolean) => payables.filter((p) => p.kind === kind && (!overdue || (p.dueDate && p.dueDate < today))).reduce((s, p) => s + p.amount - p.paid, 0);
    const today = new Date(now.toISOString().slice(0, 10));
    const commissions = await prisma.commission.groupBy({ by: ['status'], _sum: { amount: true } });
    // Meta de receitas do ano (previsão por linha de negócio) vs receitas aprovadas do ano.
    const yearStart = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
    const [targets, yearIncome] = await Promise.all([
      prisma.budgetLine.findMany({ where: { year: now.getUTCFullYear(), type: 'INCOME' }, select: { months: true } }),
      prisma.financialEntry.aggregate({ where: { deletedAt: null, status: 'APPROVED', type: 'INCOME', date: { gte: yearStart } }, _sum: { amount: true } }),
    ]);
    const topDebtors = new Map<string, number>();
    for (const r of pending) topDebtors.set(r.clientId, (topDebtors.get(r.clientId) ?? 0) + r.amount - r.paid);
    const top = [...topDebtors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    const names = new Map((await prisma.client.findMany({ where: { id: { in: top.map(([id]) => id) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    return {
      openTotal: pending.reduce((s, r) => s + r.amount - r.paid, 0),
      overdueTotal: aging.d30 + aging.d60 + aging.d90 + aging.over90,
      aging,
      monthIncome: month.find((m) => m.type === 'INCOME')?._sum.amount ?? 0,
      monthExpense: month.find((m) => m.type === 'EXPENSE')?._sum.amount ?? 0,
      commissions: Object.fromEntries(commissions.map((c) => [c.status, c._sum.amount ?? 0])),
      yearTarget: targets.reduce((s, t) => s + t.months.reduce((a, b) => a + b, 0), 0),
      yearIncome: yearIncome._sum.amount ?? 0,
      payablesOpen: payables.reduce((s, p) => s + p.amount - p.paid, 0),
      payablesOverdue: payables.filter((p) => p.dueDate && p.dueDate < today).reduce((s, p) => s + p.amount - p.paid, 0),
      suppliersOpen: owed('SUPPLIER', false),
      suppliersOverdue: owed('SUPPLIER', true),
      providersOpen: owed('PROVIDER', false),
      providersOverdue: owed('PROVIDER', true),
      topDebtors: top.map(([id, amount]) => ({ id, name: names.get(id) ?? '-', amount })),
    };
  });
}
