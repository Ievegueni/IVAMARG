import { ASSET_STATUS, formatDate, receivableStatus, STOCK_CATEGORY } from '@ivamarg/shared';
import { prisma } from '../../lib/prisma';
import { budget, investmentPlan } from '../finance/planning';
import { D } from '../stock/core';

// Dados dos relatórios e KPIs. Cada relatório = secções com colunas tipadas (render para ecrã, PDF e Excel).

export type ColType = 'text' | 'kz' | 'num' | 'pct' | 'date';
export type Section = { title: string; columns: { key: string; label: string; type: ColType }[]; rows: Record<string, string | number | null>[]; totals?: Record<string, number> };
export type ReportData = { title: string; subtitle: string; sections: Section[] };
export type Filters = { from: Date; to: Date; businessLineId?: string; userId?: string };

const sumBy = <T>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
const days = (ms: number) => Math.round((ms / 86400000) * 10) / 10;
const sub = (f: Filters) => `${formatDate(f.from)} a ${formatDate(f.to)}`;

// ─── Produção / produtividade ───

/** Produtividade por operador e por secção no período (peças concluídas, rejeitadas, horas, eficiência). */
export async function productivity(f: Filters) {
  const logs = await prisma.stageLog.findMany({
    where: { finishedAt: { gte: f.from, lte: f.to }, operatorId: { not: null } },
    include: { operator: { include: { section: true } }, stage: true, lot: { select: { productModelId: true } } },
  });
  const std = await prisma.standardTime.findMany();
  const stdOf = (model: string, stage: string) => Number(std.find((s) => s.productModelId === model && s.stageId === stage)?.minutesPerPiece ?? 0);
  type Acc = { pieces: number; rejected: number; minutes: number; stdMinutes: number; labour: number; days: Set<string> };
  const blank = (): Acc => ({ pieces: 0, rejected: 0, minutes: 0, stdMinutes: 0, labour: 0, days: new Set() });
  const byOp = new Map<string, Acc & { name: string; section: string }>();
  const bySection = new Map<string, Acc>();
  const byStage = new Map<string, { pieces: number; minutes: number }>();
  for (const l of logs) {
    const minutes = (l.finishedAt!.getTime() - l.startedAt.getTime()) / 60000;
    const s = stdOf(l.lot.productModelId, l.stageId) * l.qtyDone;
    const section = l.operator!.section?.name ?? 'Sem secção';
    const o = byOp.get(l.operatorId!) ?? { ...blank(), name: l.operator!.name, section };
    const sc = bySection.get(section) ?? blank();
    for (const a of [o, sc]) {
      a.pieces += l.qtyDone;
      a.rejected += l.qtyRejected;
      a.minutes += minutes;
      a.labour += l.labourCost;
      if (s) a.stdMinutes += s;
      a.days.add(l.finishedAt!.toISOString().slice(0, 10));
    }
    byOp.set(l.operatorId!, o);
    bySection.set(section, sc);
    const st = byStage.get(l.stage.name) ?? { pieces: 0, minutes: 0 };
    st.pieces += l.qtyDone;
    st.minutes += minutes;
    byStage.set(l.stage.name, st);
  }
  const row = (a: Acc) => ({
    pieces: a.pieces,
    rejected: a.rejected,
    perDay: a.days.size ? Math.round(a.pieces / a.days.size) : 0,
    hours: Math.round((a.minutes / 60) * 10) / 10,
    efficiency: a.stdMinutes && a.minutes ? pct(a.stdMinutes, a.minutes) : null,
    labour: a.labour,
  });
  return {
    operators: [...byOp.values()].map((o) => ({ name: o.name, section: o.section, ...row(o) })).sort((a, b) => b.pieces - a.pieces),
    sections: [...bySection.entries()].map(([name, a]) => ({ name, ...row(a) })),
    stages: [...byStage.entries()].map(([name, s]) => ({ name, pieces: s.pieces, minPerPiece: s.pieces ? Math.round((s.minutes / s.pieces) * 10) / 10 : null })),
  };
}

const prodCols = [
  { key: 'pieces', label: 'Peças', type: 'num' as const },
  { key: 'rejected', label: 'Rejeitadas', type: 'num' as const },
  { key: 'perDay', label: 'Peças/dia', type: 'num' as const },
  { key: 'hours', label: 'Horas', type: 'num' as const },
  { key: 'efficiency', label: 'Eficiência', type: 'pct' as const },
  { key: 'labour', label: 'Mão-de-obra', type: 'kz' as const },
];

async function productionReport(f: Filters): Promise<ReportData> {
  const p = await productivity(f);
  return {
    title: 'Relatório de produção',
    subtitle: sub(f),
    sections: [
      { title: 'Produtividade por operador', columns: [{ key: 'name', label: 'Operador', type: 'text' }, { key: 'section', label: 'Secção', type: 'text' }, ...prodCols], rows: p.operators },
      { title: 'Por secção', columns: [{ key: 'name', label: 'Secção', type: 'text' }, ...prodCols], rows: p.sections },
      { title: 'Tempo por etapa', columns: [{ key: 'name', label: 'Etapa', type: 'text' }, { key: 'pieces', label: 'Peças', type: 'num' }, { key: 'minPerPiece', label: 'Min/peça', type: 'num' }], rows: p.stages },
    ],
  };
}

// ─── Vendas, clientes, financeiro, comissões, stock ───

async function salesReport(f: Filters): Promise<ReportData> {
  const inv = await prisma.invoice.findMany({
    where: { status: 'ISSUED', issuedAt: { gte: f.from, lte: f.to }, ...(f.businessLineId && { businessLineId: f.businessLineId }), ...(f.userId && { sellerId: f.userId }) },
    orderBy: { issuedAt: 'asc' },
  });
  const [clients, users, lines] = await Promise.all([
    prisma.client.findMany({ where: { id: { in: inv.map((i) => i.clientId) } }, select: { id: true, name: true } }),
    prisma.user.findMany({ select: { id: true, name: true } }),
    prisma.businessLine.findMany(),
  ]);
  const cn = new Map(clients.map((c) => [c.id, c.name]));
  const un = new Map(users.map((u) => [u.id, u.name]));
  const ln = new Map(lines.map((l) => [l.id, l.name]));
  const group = (key: (i: (typeof inv)[number]) => string) => {
    const m = new Map<string, { name: string; count: number; total: number }>();
    for (const i of inv) {
      const k = key(i);
      const g = m.get(k) ?? { name: k, count: 0, total: 0 };
      g.count++;
      g.total += i.total;
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.total - a.total);
  };
  const g = [{ key: 'name', label: '', type: 'text' as const }, { key: 'count', label: 'Facturas', type: 'num' as const }, { key: 'total', label: 'Total', type: 'kz' as const }];
  return {
    title: 'Relatório de vendas',
    subtitle: sub(f),
    sections: [
      { title: 'Por comercial', columns: [{ ...g[0], label: 'Comercial' }, ...g.slice(1)], rows: group((i) => un.get(i.sellerId ?? '') ?? 'Sem comercial') },
      { title: 'Por linha de negócio', columns: [{ ...g[0], label: 'Linha' }, ...g.slice(1)], rows: group((i) => ln.get(i.businessLineId ?? '') ?? '-') },
      {
        title: 'Facturas emitidas',
        columns: [{ key: 'date', label: 'Data', type: 'date' }, { key: 'number', label: 'Número', type: 'text' }, { key: 'client', label: 'Cliente', type: 'text' }, { key: 'seller', label: 'Comercial', type: 'text' }, { key: 'total', label: 'Total', type: 'kz' }],
        rows: inv.map((i) => ({ date: i.issuedAt!.toISOString(), number: i.number, client: cn.get(i.clientId) ?? '-', seller: un.get(i.sellerId ?? '') ?? '-', total: i.total })),
        totals: { total: sumBy(inv, (i) => i.total) },
      },
    ],
  };
}

async function clientsReport(f: Filters): Promise<ReportData> {
  const clients = await prisma.client.findMany({ where: { deletedAt: null, ...(f.userId && { ownerId: f.userId }), ...(f.businessLineId && { businessLines: { some: { id: f.businessLineId } } }) }, include: { owner: { select: { name: true } } } });
  const ids = clients.map((c) => c.id);
  const [inv, rec, last] = await Promise.all([
    prisma.invoice.groupBy({ by: ['clientId'], where: { status: 'ISSUED', clientId: { in: ids }, issuedAt: { gte: f.from, lte: f.to } }, _sum: { total: true } }),
    prisma.receivable.findMany({ where: { deletedAt: null, clientId: { in: ids } } }),
    prisma.timelineEvent.groupBy({ by: ['clientId'], where: { clientId: { in: ids } }, _max: { occurredAt: true } }),
  ]);
  const rows = clients.map((c) => {
    const r = rec.filter((x) => x.clientId === c.id);
    return {
      name: c.name,
      owner: c.owner?.name ?? '-',
      invoiced: inv.find((i) => i.clientId === c.id)?._sum.total ?? 0,
      open: sumBy(r, (x) => x.amount - x.paid),
      overdue: sumBy(r.filter((x) => receivableStatus(x) === 'OVERDUE'), (x) => x.amount - x.paid),
      last: last.find((l) => l.clientId === c.id)?._max.occurredAt?.toISOString() ?? null,
    };
  }).sort((a, b) => b.invoiced - a.invoiced);
  return {
    title: 'Relatório de clientes',
    subtitle: sub(f),
    sections: [{
      title: 'Clientes',
      columns: [{ key: 'name', label: 'Cliente', type: 'text' }, { key: 'owner', label: 'Comercial', type: 'text' }, { key: 'invoiced', label: 'Facturado (período)', type: 'kz' }, { key: 'open', label: 'Em aberto', type: 'kz' }, { key: 'overdue', label: 'Em atraso', type: 'kz' }, { key: 'last', label: 'Última interacção', type: 'date' }],
      rows,
      totals: { invoiced: sumBy(rows, (r) => r.invoiced), open: sumBy(rows, (r) => r.open), overdue: sumBy(rows, (r) => r.overdue) },
    }],
  };
}

/** Previsão anual (ano da data inicial): receitas por linha (metas) e despesas por categoria, previsto vs real; plano de investimento. */
async function budgetReport(f: Filters): Promise<ReportData> {
  const year = new Date(f.from.getTime() + 3600_000).getUTCFullYear(); // Luanda (UTC+1)
  const [inc, exp, inv] = await Promise.all([budget(year, 'INCOME'), budget(year, 'EXPENSE'), investmentPlan(year)]);
  const cols = [{ key: 'name', label: 'Rubrica', type: 'text' as const }, { key: 'planned', label: 'Previsto', type: 'kz' as const }, { key: 'actual', label: 'Real', type: 'kz' as const }, { key: 'pct', label: 'Realizado', type: 'pct' as const }];
  const section = (title: string, rows: Awaited<ReturnType<typeof budget>>['rows']) => {
    const r = rows.map((x) => ({ name: x.name, planned: sumBy(x.months, (v) => v), actual: sumBy(x.actual, (v) => v) })).filter((x) => x.planned || x.actual);
    return { title, columns: cols, rows: r.map((x) => ({ ...x, pct: pct(x.actual, x.planned) })), totals: { planned: sumBy(r, (x) => x.planned), actual: sumBy(r, (x) => x.actual) } };
  };
  return {
    title: `Previsão anual ${year}`,
    subtitle: 'Previsto (backoffice Financeiro → Previsão anual) vs real (movimentos aprovados)',
    sections: [
      section('Receitas por linha de negócio (metas)', inc.rows),
      section('Despesas por categoria', exp.rows),
      {
        title: 'Plano anual de investimento',
        columns: [{ key: 'number', label: 'N.º', type: 'text' }, { key: 'description', label: 'Investimento', type: 'text' }, { key: 'supplier', label: 'Fornecedor', type: 'text' }, { key: 'total', label: 'Valor do bem', type: 'kz' }, { key: 'year', label: `A pagar em ${year}`, type: 'kz' }],
        rows: inv.rows.map(({ months: _m, status: _s, id: _i, ...r }) => r),
        totals: { year: sumBy(inv.rows, (r) => r.year) },
      },
    ],
  };
}

async function financeReport(f: Filters): Promise<ReportData> {
  const entries = await prisma.financialEntry.findMany({ where: { deletedAt: null, status: 'APPROVED', date: { gte: f.from, lte: f.to }, ...(f.businessLineId && { businessLineId: f.businessLineId }) }, include: { category: true } });
  const by = new Map<string, { type: string; name: string; total: number }>();
  for (const e of entries) {
    const k = `${e.type}:${e.category.name}`;
    const g = by.get(k) ?? { type: e.type === 'INCOME' ? 'Receita' : 'Despesa', name: e.category.name, total: 0 };
    g.total += e.amount;
    by.set(k, g);
  }
  const income = sumBy(entries.filter((e) => e.type === 'INCOME'), (e) => e.amount);
  const expense = sumBy(entries.filter((e) => e.type === 'EXPENSE'), (e) => e.amount);
  const rec = (await prisma.receivable.findMany({ where: { deletedAt: null } })).filter((r) => r.paid < r.amount);
  // Pagamentos a fornecedores/prestadores (despesas automáticas dos pagamentos de dívidas), pelo separador da dívida.
  const spIds = entries.filter((e) => e.type === 'EXPENSE' && e.supplierPaymentId).map((e) => e.supplierPaymentId!);
  const spKind = new Map((await prisma.supplierPayment.findMany({ where: { id: { in: spIds } }, select: { id: true, payable: { select: { kind: true } } } })).map((s) => [s.id, s.payable.kind]));
  const paidTo = (kind: string) => sumBy(entries.filter((e) => e.supplierPaymentId && spKind.get(e.supplierPaymentId) === kind), (e) => e.amount);
  const openPay = (await prisma.payable.findMany({ where: { deletedAt: null, ...(f.businessLineId && { businessLineId: f.businessLineId }) }, select: { amount: true, paid: true, kind: true } })).filter((p) => p.paid < p.amount);
  const owed = (kind: string) => sumBy(openPay.filter((p) => p.kind === kind), (p) => p.amount - p.paid);
  return {
    title: 'Relatório financeiro',
    subtitle: sub(f),
    sections: [
      { title: 'Resumo', columns: [{ key: 'name', label: '', type: 'text' }, { key: 'value', label: 'Valor', type: 'kz' }], rows: [{ name: 'Receitas', value: income }, { name: 'Despesas', value: expense }, { name: 'Resultado', value: income - expense }, { name: 'Contas a receber em aberto', value: sumBy(rec, (r) => r.amount - r.paid) }] },
      { title: 'Por categoria', columns: [{ key: 'type', label: 'Tipo', type: 'text' }, { key: 'name', label: 'Categoria', type: 'text' }, { key: 'total', label: 'Total', type: 'kz' }], rows: [...by.values()].sort((a, b) => a.type.localeCompare(b.type) || b.total - a.total) },
      {
        title: 'Fornecedores e prestadores de serviço',
        columns: [{ key: 'name', label: '', type: 'text' }, { key: 'paid', label: 'Pago no período', type: 'kz' }, { key: 'owed', label: 'Em dívida (hoje)', type: 'kz' }],
        rows: [{ name: 'Fornecedores', paid: paidTo('SUPPLIER'), owed: owed('SUPPLIER') }, { name: 'Prestadores de serviço', paid: paidTo('PROVIDER'), owed: owed('PROVIDER') }],
        totals: { paid: paidTo('SUPPLIER') + paidTo('PROVIDER'), owed: owed('SUPPLIER') + owed('PROVIDER') },
      },
    ],
  };
}

async function commissionsReport(f: Filters): Promise<ReportData> {
  const periods: string[] = [];
  for (let d = new Date(Date.UTC(f.from.getUTCFullYear(), f.from.getUTCMonth(), 1)); d <= f.to; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) periods.push(d.toISOString().slice(0, 7));
  const cs = await prisma.commission.findMany({ where: { period: { in: periods }, ...(f.userId && { userId: f.userId }) } });
  const users = new Map((await prisma.user.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const by = new Map<string, { name: string; base: number; amount: number; approved: number; paid: number }>();
  for (const c of cs) {
    const g = by.get(c.userId) ?? { name: users.get(c.userId) ?? '-', base: 0, amount: 0, approved: 0, paid: 0 };
    g.base += c.baseAmount;
    g.amount += c.amount;
    if (c.status !== 'CALCULATED') g.approved += c.amount;
    if (c.status === 'PAID') g.paid += c.amount;
    by.set(c.userId, g);
  }
  const rows = [...by.values()].sort((a, b) => b.amount - a.amount);
  return {
    title: 'Comissões por comercial',
    subtitle: `${periods.join(', ')}`,
    sections: [{
      title: 'Comissões',
      columns: [{ key: 'name', label: 'Comercial', type: 'text' }, { key: 'base', label: 'Base', type: 'kz' }, { key: 'amount', label: 'Comissão', type: 'kz' }, { key: 'approved', label: 'Aprovada', type: 'kz' }, { key: 'paid', label: 'Paga', type: 'kz' }],
      rows,
      totals: { base: sumBy(rows, (r) => r.base), amount: sumBy(rows, (r) => r.amount), approved: sumBy(rows, (r) => r.approved), paid: sumBy(rows, (r) => r.paid) },
    }],
  };
}

async function stockReport(f: Filters): Promise<ReportData> {
  const items = await prisma.stockItem.findMany({ where: { deletedAt: null, active: true }, include: { levels: true }, orderBy: { code: 'asc' } });
  const mov = await prisma.stockMovement.groupBy({ by: ['itemId', 'type'], where: { createdAt: { gte: f.from, lte: f.to }, type: { in: ['IN', 'OUT'] } }, _sum: { quantity: true } });
  const q = (id: string, t: string) => Number(mov.find((m) => m.itemId === id && m.type === t)?._sum.quantity ?? 0);
  const rows = items.map((i) => {
    const onHand = i.levels.reduce((s, l) => s.plus(l.onHand), D(0)).toNumber();
    const reserved = i.levels.reduce((s, l) => s.plus(l.reserved), D(0)).toNumber();
    return { code: i.code, name: i.name, unit: i.unit, onHand, reserved, available: onHand - reserved, min: Number(i.minStock), in: q(i.id, 'IN'), out: q(i.id, 'OUT'), value: Math.round(onHand * Number(i.avgCost)) };
  });
  return {
    title: 'Relatório de stock',
    subtitle: `Saldos actuais · movimentos de ${sub(f)}`,
    sections: [{
      title: 'Artigos',
      columns: [
        { key: 'code', label: 'Código', type: 'text' }, { key: 'name', label: 'Artigo', type: 'text' }, { key: 'unit', label: 'Un.', type: 'text' },
        { key: 'onHand', label: 'Físico', type: 'num' }, { key: 'reserved', label: 'Reservado', type: 'num' }, { key: 'available', label: 'Disponível', type: 'num' }, { key: 'min', label: 'Mínimo', type: 'num' },
        { key: 'in', label: 'Entradas', type: 'num' }, { key: 'out', label: 'Saídas', type: 'num' }, { key: 'value', label: 'Valor (custo médio)', type: 'kz' },
      ],
      rows,
      totals: { value: sumBy(rows, (r) => r.value) },
    }],
  };
}

/** Inventário geral: tudo o que a empresa tem em stock, por armazém e por categoria, valorizado ao custo médio. */
async function inventoryReport(): Promise<ReportData> {
  const levels = await prisma.stockLevel.findMany({ where: { onHand: { not: 0 }, item: { deletedAt: null } }, include: { item: true, warehouse: true }, orderBy: [{ warehouse: { name: 'asc' } }, { item: { code: 'asc' } }] });
  const rows = levels.map((l) => ({ warehouse: l.warehouse.name, code: l.item.code, name: l.item.name, category: STOCK_CATEGORY[l.item.category], unit: l.item.unit, qty: Number(l.onHand), cost: Math.round(Number(l.item.avgCost)), value: Math.round(Number(l.onHand) * Number(l.item.avgCost)) }));
  const group = (key: 'warehouse' | 'category') => [...new Set(rows.map((r) => r[key]))].map((k) => {
    const mine = rows.filter((r) => r[key] === k);
    return { name: k, items: mine.length, value: sumBy(mine, (r) => r.value) };
  });
  const cols = [{ key: 'name', label: 'Nome', type: 'text' as const }, { key: 'items', label: 'Artigos', type: 'num' as const }, { key: 'value', label: 'Valor', type: 'kz' as const }];
  const total = sumBy(rows, (r) => r.value);
  return {
    title: 'Inventário geral',
    subtitle: `Saldos em ${new Date().toLocaleDateString('pt-PT', { timeZone: 'Africa/Luanda' })} · valor total ${total.toLocaleString('pt-PT')} Kz`,
    sections: [
      { title: 'Por armazém', columns: cols, rows: group('warehouse'), totals: { value: total } },
      { title: 'Por categoria', columns: cols, rows: group('category'), totals: { value: total } },
      {
        title: 'Artigos',
        columns: [
          { key: 'warehouse', label: 'Armazém', type: 'text' }, { key: 'code', label: 'Código', type: 'text' }, { key: 'name', label: 'Artigo', type: 'text' }, { key: 'category', label: 'Categoria', type: 'text' },
          { key: 'unit', label: 'Un.', type: 'text' }, { key: 'qty', label: 'Quantidade', type: 'num' }, { key: 'cost', label: 'Custo médio', type: 'kz' }, { key: 'value', label: 'Valor', type: 'kz' },
        ],
        rows,
        totals: { value: total },
      },
    ],
  };
}

/** Bens da empresa (património) em uso, por categoria, com o valor de aquisição (quantidade × valor unitário). Abatidos ficam de fora. */
async function assetsReport(f: Filters): Promise<ReportData> {
  const assets = await prisma.asset.findMany({ where: { deletedAt: null, status: { not: 'WRITTEN_OFF' }, ...(f.businessLineId && { businessLineId: f.businessLineId }) }, orderBy: [{ category: 'asc' }, { number: 'asc' }] });
  const ln = new Map((await prisma.businessLine.findMany({ select: { id: true, name: true } })).map((l) => [l.id, l.name]));
  const rows = assets.map((a) => ({ number: a.number, name: a.name, category: a.category, line: ln.get(a.businessLineId ?? '') ?? '-', serialNumber: a.serialNumber, location: a.location, responsible: a.responsible, acquiredAt: a.acquiredAt && a.acquiredAt.toISOString().slice(0, 10), status: ASSET_STATUS[a.status as keyof typeof ASSET_STATUS] ?? a.status, quantity: a.quantity, unitValue: a.value, value: a.quantity * a.value }));
  const total = sumBy(rows, (r) => r.value);
  const units = sumBy(rows, (r) => r.quantity);
  const cats = [...new Set(rows.map((r) => r.category))].map((name) => { const mine = rows.filter((r) => r.category === name); return { name, items: sumBy(mine, (r) => r.quantity), value: sumBy(mine, (r) => r.value) }; });
  return {
    title: 'Bens da empresa',
    subtitle: `${f.businessLineId ? `${ln.get(f.businessLineId) ?? ''} · ` : ''}${units} bens (${rows.length} linhas) · valor de aquisição ${total.toLocaleString('pt-PT')} Kz`,
    sections: [
      { title: 'Por categoria', columns: [{ key: 'name', label: 'Categoria', type: 'text' }, { key: 'items', label: 'Unidades', type: 'num' }, { key: 'value', label: 'Valor', type: 'kz' }], rows: cats, totals: { items: units, value: total } },
      {
        title: 'Bens',
        columns: [
          { key: 'number', label: 'N.º', type: 'text' }, { key: 'name', label: 'Bem', type: 'text' }, { key: 'category', label: 'Categoria', type: 'text' }, { key: 'line', label: 'Linha', type: 'text' }, { key: 'serialNumber', label: 'N.º série / matrícula', type: 'text' },
          { key: 'location', label: 'Localização', type: 'text' }, { key: 'responsible', label: 'Responsável', type: 'text' }, { key: 'acquiredAt', label: 'Aquisição', type: 'date' }, { key: 'status', label: 'Estado', type: 'text' }, { key: 'quantity', label: 'Qtd', type: 'num' }, { key: 'unitValue', label: 'Valor unit.', type: 'kz' }, { key: 'value', label: 'Valor total', type: 'kz' },
        ],
        rows,
        totals: { quantity: units, value: total },
      },
    ],
  };
}

// ─── KPIs ───

export async function kpiValues(f: Filters) {
  const range = { gte: f.from, lte: f.to };
  const [tasks, qc, opps, sold, orders, prod] = await Promise.all([
    prisma.task.findMany({ where: { deletedAt: null, status: 'DONE', completedAt: range, ...(f.userId && { assigneeId: f.userId }) } }),
    prisma.stageLog.findMany({ where: { finishedAt: range, stage: { type: 'QUALITY' } } }),
    prisma.opportunity.findMany({ where: { deletedAt: null, closedAt: range, ...(f.userId && { ownerId: f.userId }), ...(f.businessLineId && { businessLineId: f.businessLineId }) }, include: { stage: true } }),
    prisma.invoice.aggregate({ where: { status: 'ISSUED', issuedAt: range, ...(f.userId && { sellerId: f.userId }), ...(f.businessLineId && { businessLineId: f.businessLineId }) }, _sum: { total: true } }),
    prisma.order.findMany({ where: { deletedAt: null, productionOrders: { some: { completedAt: range } } }, include: { productionOrders: { select: { completedAt: true } } } }),
    productivity(f),
  ]);
  const withDue = tasks.filter((t) => t.dueAt);
  const inspected = sumBy(qc, (l) => l.qtyIn);
  const won = opps.filter((o) => o.stage.isWon);
  const doneOrders = orders.filter((o) => o.deadline);
  const onTime = doneOrders.filter((o) => Math.max(...o.productionOrders.map((p) => p.completedAt?.getTime() ?? 0)) <= o.deadline!.getTime() + 86400000);

  const effRows = prod.operators.filter((o) => o.efficiency !== null);
  const values: Record<string, number | null> = {
    tasks_on_time: pct(withDue.filter((t) => t.completedAt! <= t.dueAt!).length, withDue.length),
    tasks_avg_days: tasks.length ? days(sumBy(tasks, (t) => t.completedAt!.getTime() - t.createdAt.getTime()) / tasks.length) : null,
    pieces_per_day: prod.sections.length ? Math.round(sumBy(prod.sections, (s) => s.perDay)) : null,
    efficiency: effRows.length ? Math.round(sumBy(effRows, (o) => o.efficiency! * o.pieces) / sumBy(effRows, (o) => o.pieces)) : null,
    defect_rate: pct(sumBy(qc, (l) => l.qtyRejected + l.qtyRework), inspected),
    rework_rate: pct(sumBy(qc, (l) => l.qtyRework), inspected),
    scrap_rate: pct(sumBy(qc, (l) => l.qtyRejected), inspected),
    conversion: pct(won.length, opps.length),
    sold_value: sold._sum.total ?? 0,
    sales_cycle: won.length ? days(sumBy(won, (o) => o.closedAt!.getTime() - o.createdAt.getTime()) / won.length) : null,
    orders_on_time: pct(onTime.length, doneOrders.length),
  };
  const defs = await prisma.kpiDefinition.findMany({ where: { active: true }, include: { targets: true } });
  return defs.map((d) => {
    const target = d.targets.find((t) => t.userId === (f.userId ?? null)) ?? d.targets.find((t) => t.userId === null);
    const value = values[d.key] ?? null;
    const t = target ? Number(target.value) : null;
    return { key: d.key, name: d.name, unit: d.unit, higher: d.higher, value, target: t, ok: value === null || t === null ? null : d.higher ? value >= t : value <= t };
  });
}

async function performanceReport(f: Filters): Promise<ReportData> {
  const k = await kpiValues(f);
  return {
    title: 'Relatório de desempenho (KPIs)',
    subtitle: sub(f),
    sections: [{
      title: 'Indicadores',
      columns: [{ key: 'name', label: 'Indicador', type: 'text' }, { key: 'value', label: 'Valor', type: 'num' }, { key: 'unit', label: 'Unidade', type: 'text' }, { key: 'target', label: 'Meta', type: 'num' }, { key: 'state', label: 'Estado', type: 'text' }],
      rows: k.map((x) => ({ name: x.name, value: x.value, unit: x.unit, target: x.target, state: x.ok === null ? '-' : x.ok ? 'Cumprida' : 'Abaixo' })),
    }],
  };
}

export const REPORTS = {
  sales: { label: 'Vendas', build: salesReport },
  clients: { label: 'Clientes', build: clientsReport },
  production: { label: 'Produção e produtividade', build: productionReport },
  stock: { label: 'Stock', build: stockReport },
  inventory: { label: 'Inventário geral (stock)', build: inventoryReport },
  assets: { label: 'Bens da empresa', build: assetsReport },
  performance: { label: 'Desempenho (KPIs)', build: performanceReport },
  finance: { label: 'Financeiro', build: financeReport },
  budget: { label: 'Previsão anual e investimentos', build: budgetReport },
  commissions: { label: 'Comissões', build: commissionsReport },
} as const;
export type ReportType = keyof typeof REPORTS;
