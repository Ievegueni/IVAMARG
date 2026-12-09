import { formatDate, formatKz, INVESTMENT_KIND, INVESTMENT_STATUS, investmentSchedule } from '@ivamarg/shared';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../app/auth';
import { SearchSelect, type Opt } from '../../components/SearchSelect';
import { Alert, Badge, Button, Card, ConfirmModal, Field, Input, Modal, Pagination, Select, Table, Tabs, Td, Textarea } from '../../components/ui';
import { api, toQuery } from '../../lib/api';
import { errMsg, localDate } from '../../lib/format';
import { useBusinessLines } from '../../lib/options';
import { useApi, type Page } from '../../lib/useApi';

const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);

// ─── Investimentos ───

type Inv = {
  id: string; number: string; description: string; kind: keyof typeof INVESTMENT_KIND; supplierId: string; supplier: { id: string; name: string; kind?: string }; categoryId: string; category: { name: string };
  total: number; downPayment: number; interestRate: number; installments: number; date: string; firstDueDate: string; businessLineId: string | null; notes: string | null;
  status: keyof typeof INVESTMENT_STATUS; toPay: number; interest: number; paid: number; balance: number; nextDue: { dueDate: string; amount: number; overdue: boolean } | null;
};
type InvDetail = Inv & { schedule: { n: number; dueDate: string; amount: number; interest: number; paid: number; payableId: string | null }[] };
const invTone = (s: Inv['status']) => (s === 'PAID' ? 'green' : s === 'ACTIVE' ? 'amber' : 'slate');

export function Investments() {
  const { can } = useAuth();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const list = useApi<Page<Inv>>(`/finance/investments${toQuery({ page, status })}`);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<Inv | 'new' | null>(null);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select className="w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">Todos</option><option value="PLANNED">Planeados</option><option value="ACTIVE">Confirmados</option>
        </Select>
        {can('finance.create') && <Button className="ml-auto" onClick={() => setEditing('new')}>Novo investimento</Button>}
      </div>
      <Alert>{list.error}</Alert>
      <Card>
        <Table head={['N.º', 'Bem', 'Fornecedor', 'Valor do bem', 'Pagamento', 'Total a pagar', 'Pago', 'Próximo vencimento', 'Estado']} empty={list.data?.items.length === 0}>
          {list.data?.items.map((i) => (
            <tr key={i.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(i.id)}>
              <Td className="whitespace-nowrap">{i.number}</Td>
              <Td className="font-medium">{i.description}<div className="text-xs text-slate-500">{INVESTMENT_KIND[i.kind]}</div></Td>
              <Td>{i.supplier.name}</Td>
              <Td className="text-right">{formatKz(i.total)}</Td>
              <Td className="text-xs whitespace-nowrap">{i.downPayment > 0 && <>Entrada {formatKz(i.downPayment)}<br /></>}{i.installments} × mês{i.interestRate > 0 && ` · ${i.interestRate}%/ano`}</Td>
              <Td className="text-right">{formatKz(i.toPay)}</Td>
              <Td className="text-right">{formatKz(i.paid)}</Td>
              <Td className={i.nextDue?.overdue ? 'text-red-700' : ''}>{i.nextDue ? `${formatDate(i.nextDue.dueDate)} · ${formatKz(i.nextDue.amount)}` : '-'}</Td>
              <Td><Badge tone={invTone(i.status)}>{INVESTMENT_STATUS[i.status]}</Badge></Td>
            </tr>
          ))}
        </Table>
        {list.data && <Pagination {...list.data} onPage={setPage} />}
      </Card>
      {open && <InvestmentModal id={open} onClose={() => setOpen(null)} onChanged={list.reload} onEdit={(i) => { setOpen(null); setEditing(i); }} />}
      {editing && <InvestmentForm inv={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={(id) => { setEditing(null); list.reload(); setOpen(id); }} />}
    </>
  );
}

function InvestmentForm({ inv, onClose, onSaved }: { inv: Inv | null; onClose: () => void; onSaved: (id: string) => void }) {
  const lines = useBusinessLines();
  const cats = useApi<{ id: string; name: string; type: string; active: boolean }[]>('/finance/categories');
  const [supplier, setSupplier] = useState<Opt | null>(inv ? { id: inv.supplier.id, label: inv.supplier.name } : null);
  const d10 = (s?: string) => s?.slice(0, 10) ?? '';
  const [f, setF] = useState({
    description: inv?.description ?? '', kind: inv?.kind ?? 'MOVABLE', categoryId: inv?.categoryId ?? '', total: inv ? String(inv.total) : '', downPayment: inv ? String(inv.downPayment) : '0',
    interestRate: inv ? String(inv.interestRate) : '0', installments: inv ? String(inv.installments) : '12', date: d10(inv?.date) || localDate(), firstDueDate: d10(inv?.firstDueDate), businessLineId: inv?.businessLineId ?? '', notes: inv?.notes ?? '',
  });
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const categoryId = f.categoryId || cats.data?.find((c) => c.type === 'EXPENSE' && c.name === 'Investimentos')?.id || '';
  const n = Number(f.installments);
  const preview = Number(f.total) > 0 && n >= 1 && n <= 60 && f.firstDueDate
    ? investmentSchedule({ total: Number(f.total), downPayment: Number(f.downPayment) || 0, interestRate: Number(f.interestRate) || 0, installments: n, date: new Date(`${f.date}T00:00:00Z`), firstDueDate: new Date(`${f.firstDueDate}T00:00:00Z`) })
    : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!supplier) return setError('Seleccione o fornecedor');
    try {
      const r = await api<{ id: string }>(inv ? `/finance/investments/${inv.id}` : '/finance/investments', { method: inv ? 'PUT' : 'POST', body: { ...f, categoryId, supplierId: supplier.id } });
      onSaved(r.id);
    } catch (err) {
      setError(errMsg(err));
    }
  };
  const inst = preview?.filter((r) => r.n > 0) ?? [];
  return (
    <Modal open wide title={inv ? `Editar ${inv.number}` : 'Novo investimento'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Alert>{error}</Alert>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bem a adquirir"><Input required value={f.description} onChange={set('description')} placeholder="ex.: Viatura de carga, armazém em Viana" /></Field>
          <Field label="Tipo"><Select value={f.kind} onChange={set('kind')}>{Object.entries(INVESTMENT_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Fornecedor / vendedor"><SearchSelect path="/finance/suppliers" map={(s: { id: string; name: string; nif: string | null }) => ({ id: s.id, label: s.name, hint: s.nif })} placeholder="Fornecedor…" value={supplier} onChange={setSupplier} /></Field>
          <Field label="Categoria de despesa"><Select required value={categoryId} onChange={set('categoryId')}><option value="">-</option>{cats.data?.filter((c) => c.type === 'EXPENSE' && c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label="Valor do bem (Kz)"><Input type="number" min={1} step={1} required value={f.total} onChange={set('total')} /></Field>
          <Field label="Entrada (Kz)"><Input type="number" min={0} step={1} value={f.downPayment} onChange={set('downPayment')} /></Field>
          <Field label="N.º de prestações mensais (1 a 60)"><Input type="number" min={1} max={60} step={1} required value={f.installments} onChange={set('installments')} /></Field>
          <Field label="Juros (% ao ano, 0 = sem juros)"><Input type="number" min={0} max={100} step="0.001" value={f.interestRate} onChange={set('interestRate')} /></Field>
          <Field label="Data de aquisição (entrada)"><Input type="date" required value={f.date} onChange={set('date')} /></Field>
          <Field label="1.ª prestação"><Input type="date" required value={f.firstDueDate} onChange={set('firstDueDate')} /></Field>
          <Field label="Linha de negócio"><Select value={f.businessLineId} onChange={set('businessLineId')}><option value="">-</option>{lines.data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
        </div>
        <Field label="Notas"><Textarea value={f.notes} onChange={set('notes')} /></Field>
        {preview && (
          <div className="rounded-lg bg-slate-50 p-3 text-sm">
            <b>{inst.length} prestação(ões) de {formatKz(inst[0]?.amount ?? 0)}</b>
            {Number(f.downPayment) > 0 && <> + entrada {formatKz(Number(f.downPayment))}</>}
            {' · '}juros {formatKz(sum(preview.map((r) => r.interest)))} · total a pagar <b>{formatKz(sum(preview.map((r) => r.amount)))}</b>
            {inst.length > 0 && <> · última a {formatDate(inst.at(-1)!.dueDate)}</>}
          </div>
        )}
        <p className="text-xs text-slate-500">Fica "Planeado" (entra no plano anual). Ao confirmar a aquisição, a entrada e as prestações passam a dívidas ao fornecedor, pagas em Fornecedores e prestadores, com alertas de vencimento.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button><Button type="submit">Guardar</Button></div>
      </form>
    </Modal>
  );
}

function InvestmentModal({ id, onClose, onChanged, onEdit }: { id: string; onClose: () => void; onChanged: () => void; onEdit: (i: Inv) => void }) {
  const { can } = useAuth();
  const r = useApi<InvDetail>(`/finance/investments/${id}`);
  const [confirm, setConfirm] = useState<'confirm' | 'delete' | null>(null);
  const [error, setError] = useState('');
  const d = r.data;
  const done = () => { r.reload(); onChanged(); };
  return (
    <Modal open wide title={d ? `${d.number} · ${d.description}` : 'Investimento'} onClose={onClose}>
      {!d ? <div className="text-slate-500">{r.error ?? 'A carregar…'}</div> : (
        <div className="space-y-4">
          <Alert>{error}</Alert>
          <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div><div className="text-xs text-slate-500">Fornecedor</div>{d.supplier.name}</div>
            <div><div className="text-xs text-slate-500">Valor do bem</div>{formatKz(d.total)}</div>
            <div><div className="text-xs text-slate-500">Juros</div>{formatKz(d.interest)}{d.interestRate > 0 && ` (${d.interestRate}%/ano)`}</div>
            <div><div className="text-xs text-slate-500">Estado</div><Badge tone={invTone(d.status)}>{INVESTMENT_STATUS[d.status]}</Badge></div>
            <div><div className="text-xs text-slate-500">Total a pagar</div><b>{formatKz(d.toPay)}</b></div>
            <div><div className="text-xs text-slate-500">Pago</div>{formatKz(d.paid)}</div>
            <div><div className="text-xs text-slate-500">Em dívida</div>{formatKz(d.balance)}</div>
            <div><div className="text-xs text-slate-500">Categoria</div>{d.category.name}</div>
          </div>
          {d.notes && <p className="text-sm text-slate-600">{d.notes}</p>}
          <Card>
            <Table head={['', 'Vencimento', 'Valor', 'dos quais juros', 'Pago']}>
              {d.schedule.map((s) => (
                <tr key={s.n}>
                  <Td>{s.n === 0 ? 'Entrada' : `${s.n}/${d.installments}`}</Td><Td>{formatDate(s.dueDate)}</Td>
                  <Td className="text-right">{formatKz(s.amount)}</Td><Td className="text-right text-slate-500">{formatKz(s.interest)}</Td>
                  <Td className="text-right">{s.paid >= s.amount ? <Badge tone="green">Pago</Badge> : s.paid ? formatKz(s.paid) : '-'}</Td>
                </tr>
              ))}
            </Table>
          </Card>
          {d.status !== 'PLANNED' && <p className="text-xs text-slate-500">Os pagamentos registam-se em <Link className="text-brand-600 hover:underline" to={`/financeiro?tab=${d.supplier.kind === 'PROVIDER' ? 'providers' : 'payables'}`} onClick={onClose}>{d.supplier.kind === 'PROVIDER' ? 'Prestadores de serviço' : 'Fornecedores'}</Link> (procure por {d.number}).</p>}
          <div className="flex flex-wrap gap-2">
            {d.status === 'PLANNED' && can('finance.approve') && <Button onClick={() => setConfirm('confirm')}>Confirmar aquisição</Button>}
            {d.status === 'PLANNED' && can('finance.edit') && <Button variant="secondary" onClick={() => onEdit(d)}>Editar</Button>}
            {can('finance.delete') && d.paid === 0 && <Button variant="danger" onClick={() => setConfirm('delete')}>Eliminar</Button>}
          </div>
        </div>
      )}
      {confirm === 'confirm' && <ConfirmModal title="Confirmar aquisição" message={`Cria ${d!.schedule.length} pagamento(s) a ${d!.supplier.name} (total ${formatKz(d!.toPay)}). Depois disto o plano já não se edita.`} onClose={() => setConfirm(null)}
        onConfirm={async () => { try { await api(`/finance/investments/${id}/confirm`, { method: 'POST' }); done(); } catch (e) { setError(errMsg(e)); } }} />}
      {confirm === 'delete' && <ConfirmModal danger title="Eliminar investimento" message="O investimento e as prestações ainda por pagar deixam de aparecer." onClose={() => setConfirm(null)}
        onConfirm={async () => { try { await api(`/finance/investments/${id}`, { method: 'DELETE' }); onChanged(); onClose(); } catch (e) { setError(errMsg(e)); } }} />}
    </Modal>
  );
}

// ─── Previsão anual: receitas (metas por linha), despesas (por categoria), investimentos ───

type BudgetRow = { refId: string; name: string; months: number[]; actual: number[] };

export function Budget() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [view, setView] = useState<'INCOME' | 'EXPENSE' | 'INVESTMENT'>('INCOME');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select className="w-28" value={year} onChange={(e) => setYear(Number(e.target.value))}>{[-1, 0, 1, 2].map((k) => new Date().getFullYear() + k).map((y) => <option key={y}>{y}</option>)}</Select>
        <Tabs value={view} onChange={setView} tabs={[['INCOME', 'Receitas (metas)'], ['EXPENSE', 'Despesas'], ['INVESTMENT', 'Investimentos']]} />
        <Link to="/relatorios" className="ml-auto text-sm text-brand-600 hover:underline">Exportar PDF/Excel (Relatórios → Previsão anual)</Link>
      </div>
      {view === 'INVESTMENT' ? <InvestmentPlan year={year} /> : <BudgetGrid key={`${year}${view}`} year={year} type={view} />}
    </div>
  );
}

function BudgetGrid({ year, type }: { year: number; type: 'INCOME' | 'EXPENSE' }) {
  const { can } = useAuth();
  const r = useApi<{ rows: BudgetRow[] }>(`/finance/budget${toQuery({ year, type })}`);
  const [edits, setEdits] = useState<Record<string, number[]>>({});
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string }>();
  const rows = (r.data?.rows ?? []).map((x) => ({ ...x, months: edits[x.refId] ?? x.months }));
  const editable = can('finance.edit');
  const setCell = (row: BudgetRow, m: number, v: string) => setEdits({ ...edits, [row.refId]: row.months.map((x, k) => (k === m ? Math.max(0, Math.round(Number(v) || 0)) : x)) });
  const fill = (row: BudgetRow) => setEdits({ ...edits, [row.refId]: Array(12).fill(row.months[0]) });
  const save = async () => {
    try {
      for (const [refId, months] of Object.entries(edits)) await api('/finance/budget', { method: 'PUT', body: { year, type, refId, months } });
      setEdits({});
      setMsg({ tone: 'success', text: 'Previsão guardada.' });
      r.reload();
    } catch (e) {
      setMsg({ tone: 'error', text: errMsg(e) });
    }
  };
  const planned = sum(rows.map((x) => sum(x.months)));
  const actual = sum(rows.map((x) => sum(x.actual)));
  const pct = (a: number, p: number) => (p ? `${Math.round((a / p) * 100)}%` : '-');
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-4"><div className="text-xs text-slate-500">{type === 'INCOME' ? 'Meta de receitas' : 'Despesas previstas'} {year}</div><div className="text-xl font-semibold">{formatKz(planned)}</div></Card>
        <Card className="p-4"><div className="text-xs text-slate-500">Real (aprovado)</div><div className="text-xl font-semibold">{formatKz(actual)}</div></Card>
        <Card className="p-4"><div className="text-xs text-slate-500">{type === 'INCOME' ? 'Meta atingida' : 'Orçamento gasto'}</div><div className={`text-xl font-semibold ${type === 'EXPENSE' && actual > planned && planned ? 'text-red-700' : ''}`}>{pct(actual, planned)}</div></Card>
      </div>
      <Alert tone={msg?.tone}>{msg?.text ?? r.error}</Alert>
      {editable && <p className="text-xs text-slate-500">{type === 'INCOME' ? 'Meta de receita por linha de negócio e mês.' : 'Previsão de despesa por categoria e mês.'} "Repetir" copia o valor de Janeiro para todos os meses. Por baixo de cada linha: o real do mês.</p>}
      <Card>
        <Table head={[type === 'INCOME' ? 'Linha de negócio' : 'Categoria', ...MONTHS, 'Ano', 'Real', '%']} empty={r.data?.rows.length === 0}>
          {rows.map((row) => (
            <tr key={row.refId || 'other'} className="align-top">
              <Td className="min-w-40 font-medium">{row.name}{editable && row.refId && <button type="button" className="ml-2 cursor-pointer text-xs font-normal text-brand-600 hover:underline" onClick={() => fill(row)}>Repetir</button>}</Td>
              {row.months.map((v, m) => (
                <Td key={m} className="p-1">
                  {editable && row.refId ? <div className="w-36"><Input type="number" min={0} step={1} className="px-2 text-right" value={v || ''} placeholder="0" onChange={(e) => setCell(row, m, e.target.value)} /></div> : <div className="text-right">{v ? formatKz(v) : '-'}</div>}
                  <div className={`mt-0.5 text-right text-xs ${row.actual[m] > v && v && type === 'EXPENSE' ? 'text-red-700' : 'text-slate-500'}`}>{row.actual[m] ? formatKz(row.actual[m]) : ''}</div>
                </Td>
              ))}
              <Td className="text-right font-semibold whitespace-nowrap">{formatKz(sum(row.months))}</Td>
              <Td className="text-right whitespace-nowrap">{formatKz(sum(row.actual))}</Td>
              <Td className="text-right">{pct(sum(row.actual), sum(row.months))}</Td>
            </tr>
          ))}
          {rows.length > 0 && (
            <tr className="border-t-2 border-slate-200 font-semibold">
              <Td>Total</Td>
              {MONTHS.map((_, m) => <Td key={m} className="text-right whitespace-nowrap">{formatKz(sum(rows.map((x) => x.months[m])))}<div className="text-xs font-normal text-slate-500">{formatKz(sum(rows.map((x) => x.actual[m])))}</div></Td>)}
              <Td className="text-right whitespace-nowrap">{formatKz(planned)}</Td><Td className="text-right whitespace-nowrap">{formatKz(actual)}</Td><Td className="text-right">{pct(actual, planned)}</Td>
            </tr>
          )}
        </Table>
      </Card>
      {editable && Object.keys(edits).length > 0 && (
        <div className="sticky bottom-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setEdits({})}>Descartar</Button>
          <Button onClick={save}>Guardar alterações ({Object.keys(edits).length})</Button>
        </div>
      )}
    </>
  );
}

function InvestmentPlan({ year }: { year: number }) {
  const r = useApi<{ rows: { id: string; number: string; description: string; supplier: string; status: keyof typeof INVESTMENT_STATUS; total: number; months: number[]; year: number }[]; months: number[] }>(`/finance/investment-plan${toQuery({ year })}`);
  return (
    <>
      <Card className="p-4"><div className="text-xs text-slate-500">A pagar em investimentos em {year} (planeados e confirmados)</div><div className="text-xl font-semibold">{formatKz(sum(r.data?.months ?? []))}</div></Card>
      <Alert>{r.error}</Alert>
      <Card>
        <Table head={['Investimento', 'Estado', ...MONTHS, 'Ano']} empty={r.data?.rows.length === 0}>
          {r.data?.rows.map((x) => (
            <tr key={x.id}>
              <Td className="min-w-48 font-medium">{x.description}<div className="text-xs font-normal text-slate-500">{x.number} · {x.supplier}</div></Td>
              <Td><Badge tone={invTone(x.status)}>{INVESTMENT_STATUS[x.status]}</Badge></Td>
              {x.months.map((v, m) => <Td key={m} className="text-right whitespace-nowrap">{v ? formatKz(v) : '-'}</Td>)}
              <Td className="text-right font-semibold whitespace-nowrap">{formatKz(x.year)}</Td>
            </tr>
          ))}
          {!!r.data?.rows.length && (
            <tr className="border-t-2 border-slate-200 font-semibold">
              <Td>Total</Td><Td />
              {r.data.months.map((v, m) => <Td key={m} className="text-right whitespace-nowrap">{formatKz(v)}</Td>)}
              <Td className="text-right whitespace-nowrap">{formatKz(sum(r.data.months))}</Td>
            </tr>
          )}
        </Table>
      </Card>
    </>
  );
}
