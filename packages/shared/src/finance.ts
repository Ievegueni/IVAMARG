// Regras financeiras puras (comissões, estado de contas a receber).

export const COMMISSION_BASE = { INVOICED: 'Valor facturado', RECEIVED: 'Valor recebido' } as const;
export const COMMISSION_TYPE = { PERCENT: 'Percentagem', FIXED: 'Valor fixo' } as const;
export const COMMISSION_STATUS = { CALCULATED: 'Calculada', APPROVED: 'Aprovada', PAID: 'Paga' } as const;
/** Tipo de entidade a quem se paga: separa Fornecedores e Prestadores no Financeiro. */
export const SUPPLIER_KIND = { SUPPLIER: 'Fornecedor', PROVIDER: 'Prestador de serviço', BOTH: 'Fornecedor e prestador' } as const;
export const PAYABLE_KIND = { SUPPLIER: 'Fornecedores', PROVIDER: 'Prestadores de serviço' } as const;
export const PAYMENT_METHODS = { TRANSFER: 'Transferência', CASH: 'Numerário', TPA: 'TPA / Multicaixa', CHEQUE: 'Cheque', OTHER: 'Outro' } as const;
export const RECEIVABLE_STATUS = { OPEN: 'Em aberto', PARTIAL: 'Parcial', PAID: 'Pago', OVERDUE: 'Em atraso' } as const;

export type CommissionRule = {
  id: string;
  type: 'PERCENT' | 'FIXED';
  value: number; // % (ex.: 2.5) ou Kz
  base: 'INVOICED' | 'RECEIVED';
  userId: string | null;
  businessLineId: string | null;
  productModelId: string | null;
};
export type CommissionItem = { amount: number; quantity: number; productModelId?: string | null };

/** Especificidade: produto > comercial > linha de negócio > geral. */
const score = (r: CommissionRule) => (r.productModelId ? 4 : 0) + (r.userId ? 2 : 0) + (r.businessLineId ? 1 : 0);

/**
 * Comissão de um documento (factura ou recebimento) para um comercial.
 * Cada linha usa a regra mais específica que se aplica. PERCENT = % do valor da linha;
 * FIXED com produto = Kz por unidade; FIXED sem produto = Kz uma vez por documento.
 * `share` = fracção do documento que conta (recebimento parcial = pago / total).
 */
export function computeCommission(
  doc: { sellerId: string; businessLineId: string | null; items: CommissionItem[]; share?: number },
  rules: CommissionRule[],
  base: 'INVOICED' | 'RECEIVED',
) {
  const share = doc.share ?? 1;
  const applicable = rules
    .filter((r) => r.base === base && (!r.userId || r.userId === doc.sellerId) && (!r.businessLineId || r.businessLineId === doc.businessLineId))
    .sort((a, b) => score(b) - score(a));
  let amount = 0;
  let baseAmount = 0;
  const fixedDocRules = new Set<string>();
  const used = new Set<string>();
  for (const it of doc.items) {
    const rule = applicable.find((r) => !r.productModelId || r.productModelId === it.productModelId);
    if (!rule) continue;
    used.add(rule.id);
    baseAmount += it.amount * share;
    if (rule.type === 'PERCENT') amount += it.amount * share * (rule.value / 100);
    else if (rule.productModelId) amount += rule.value * it.quantity * share;
    else fixedDocRules.add(rule.id);
  }
  for (const id of fixedDocRules) amount += applicable.find((r) => r.id === id)!.value * share;
  return { amount: Math.round(amount), baseAmount: Math.round(baseAmount), ruleIds: [...used] };
}

/** Estado de uma conta a receber num dado dia. */
export function receivableStatus(r: { amount: number; paid: number; dueDate: Date | string | null }, now = new Date()) {
  if (r.paid >= r.amount) return 'PAID' as const;
  if (r.dueDate && new Date(r.dueDate) < new Date(now.toISOString().slice(0, 10))) return 'OVERDUE' as const;
  return r.paid > 0 ? ('PARTIAL' as const) : ('OPEN' as const);
}

// ─── Despesas fixas/variáveis, investimentos e previsões ───

export const EXPENSE_NATURE = { FIXED: 'Fixa', VARIABLE: 'Variável' } as const;
export const RECURRENCE = { WEEKLY: 'Semanal', MONTHLY: 'Mensal', YEARLY: 'Anual' } as const;
export const INVESTMENT_KIND = { MOVABLE: 'Móvel', IMMOVABLE: 'Imóvel' } as const;
export const INVESTMENT_STATUS = { PLANNED: 'Planeado', ACTIVE: 'Em pagamento', PAID: 'Pago' } as const;

/** Data `n` períodos depois de `start` (dia do mês preso ao último dia: 31/01 + 1 mês = 28/02, +2 = 31/03). */
export function addPeriods(start: Date, recurrence: keyof typeof RECURRENCE, n: number) {
  if (recurrence === 'WEEKLY') return new Date(start.getTime() + n * 7 * 86400000);
  const months = start.getUTCMonth() + n * (recurrence === 'YEARLY' ? 12 : 1);
  const y = start.getUTCFullYear() + Math.floor(months / 12);
  const m = ((months % 12) + 12) % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(start.getUTCDate(), last)));
}

/**
 * Plano de pagamento de um investimento: entrada (na data de aquisição) + prestações mensais
 * constantes (sistema francês) sobre o financiado, à taxa de juro anual indicada (0 = sem juros).
 * Arredonda a Kz; a última prestação acerta a diferença.
 */
export function investmentSchedule(inv: { total: number; downPayment: number; interestRate: number; installments: number; date: Date; firstDueDate: Date }) {
  const rows: { n: number; dueDate: Date; amount: number; interest: number }[] = [];
  if (inv.downPayment > 0) rows.push({ n: 0, dueDate: inv.date, amount: inv.downPayment, interest: 0 });
  const financed = inv.total - inv.downPayment;
  const n = inv.installments;
  if (financed <= 0 || n < 1) return rows;
  const i = inv.interestRate / 100 / 12;
  const pmt = Math.round(i ? (financed * i) / (1 - (1 + i) ** -n) : financed / n);
  let balance = financed;
  for (let k = 1; k <= n; k++) {
    const interest = Math.round(balance * i);
    const amount = k === n ? balance + interest : pmt;
    balance -= amount - interest;
    rows.push({ n: k, dueDate: addPeriods(inv.firstDueDate, 'MONTHLY', k - 1), amount, interest });
  }
  return rows;
}
