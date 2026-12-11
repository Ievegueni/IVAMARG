import { COMMISSION_STATUS, EXPENSE_NATURE, formatDate, formatKz, PAYMENT_METHODS, SUPPLIER_KIND, RECEIVABLE_STATUS, RECURRENCE } from '@ivamarg/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../app/auth';
import { ClientSelect } from '../../components/ClientSelect';
import { SearchSelect, type Opt } from '../../components/SearchSelect';
import { Alert, Badge, Button, Card, ConfirmModal, Field, Input, Modal, PageHeader, Pagination, Select, Table, Tabs, Td, Textarea } from '../../components/ui';
import { api, toQuery } from '../../lib/api';
import { errMsg, localDate, monthStartDate } from '../../lib/format';
import { useBusinessLines, useUserOptions } from '../../lib/options';
import { useTabCounts } from '../../lib/notifications';
import { useApi, type Page } from '../../lib/useApi';
import { Budget, Investments } from './PlanningTabs';

type Rec = { id: string; clientId: string; clientName?: string; description: string; amount: number; paid: number; balance: number; dueDate: string | null; status: keyof typeof RECEIVABLE_STATUS; invoice: { number: string | null } | null };
type RecDetail = Rec & { payments: { id: string; amount: number; method: keyof typeof PAYMENT_METHODS; paidAt: string; reference: string | null; cancelledAt: string | null }[] };
const tone = (s: Rec['status']) => (s === 'PAID' ? 'green' : s === 'OVERDUE' ? 'red' : s === 'PARTIAL' ? 'amber' : 'slate');

export function FinancePage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const counts = useTabCounts('/financeiro');
  const tabs = ([
    can('finance.viewAll') && ['dash', 'Painel'],
    ['receivables', 'Contas a receber'],
    can('finance.viewAll') && ['payables', 'Fornecedores'],
    can('finance.viewAll') && ['providers', 'Prestadores de serviço'],
    can('finance.viewAll') && ['entries', 'Receitas e despesas'],
    (can('finance.viewAll') || can('finance.create')) && ['expenses', 'Despesas fixas e variáveis'],
    can('finance.viewAll') && ['investments', 'Investimentos'],
    can('finance.viewAll') && ['budget', 'Previsão anual'],
    ['commissions', 'Comissões'],
  ].filter(Boolean) as ['dash' | 'receivables' | 'payables' | 'providers' | 'entries' | 'expenses' | 'investments' | 'budget' | 'commissions', string][]);
  const [tab, setTab] = useState(tabs.find((t) => t[0] === params.get('tab'))?.[0] ?? (params.get('status') ? 'receivables' : tabs[0][0]));
  // Links internos (?tab=…) com a página já aberta também mudam de separador.
  const fromUrl = tabs.find((t) => t[0] === params.get('tab'))?.[0];
  useEffect(() => { if (fromUrl) setTab(fromUrl); }, [fromUrl]);
  return (
    <>
      <PageHeader title="Financeiro" />
      {/* Separador no URL: abrir o separador marca os seus avisos como vistos (Layout). */}
      <Tabs value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} tabs={tabs} counts={counts} />
      {tab === 'dash' && <FinanceDash />}
      {tab === 'receivables' && <Receivables initialStatus={params.get('status') ?? 'OPEN_ALL'} />}
      {tab === 'payables' && <Payables key="SUPPLIER" kind="SUPPLIER" />}
      {tab === 'providers' && <Payables key="PROVIDER" kind="PROVIDER" />}
      {tab === 'entries' && <Entries pendingOnly={!!params.get('pendentes')} />}
      {tab === 'expenses' && <Entries expenses pendingOnly={!!params.get('pendentes')} />}
      {tab === 'investments' && <Investments />}
      {tab === 'budget' && <Budget />}
      {tab === 'commissions' && <Commissions />}
    </>
  );
}

function FinanceDash() {
  const r = useApi<{ yearTarget: number; yearIncome: number; openTotal: number; overdueTotal: number; aging: Record<string, number>; monthIncome: number; monthExpense: number; payablesOpen: number; payablesOverdue: number; suppliersOpen: number; suppliersOverdue: number; providersOpen: number; providersOverdue: number; commissions: Record<string, number>; topDebtors: { id: string; name: string; amount: number }[] }>('/finance/dashboard');
  if (r.error) return <Alert>{r.error}</Alert>;
  const d = r.data;
  if (!d) return <div className="text-slate-500">A carregar…</div>;
  const stat = (label: string, v: number, t?: 'red') => <Card className="p-4"><div className="text-xs text-slate-500">{label}</div><div className={`mt-1 text-xl font-semibold ${t === 'red' && v ? 'text-red-700' : ''}`}>{formatKz(v)}</div></Card>;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-6">
        {stat('Em aberto', d.openTotal)}
        {stat('Em atraso', d.overdueTotal, 'red')}
        {stat('Recebido este mês', d.monthIncome)}
        {stat('Despesas este mês', d.monthExpense)}
        {stat('Comissões por aprovar', d.commissions.CALCULATED ?? 0)}
        {stat('Comissões por pagar', d.commissions.APPROVED ?? 0)}
        {stat('A pagar a fornecedores', d.suppliersOpen)}
        {stat('Fornecedores em atraso', d.suppliersOverdue, 'red')}
        {stat('A pagar a prestadores', d.providersOpen)}
        {stat('Prestadores em atraso', d.providersOverdue, 'red')}
        {d.yearTarget > 0 && stat(`Meta de receitas ${new Date().getFullYear()}`, d.yearTarget)}
        {d.yearTarget > 0 && (
          <Card className="p-4">
            <div className="text-xs text-slate-500">Receitas do ano</div>
            <div className="mt-1 text-xl font-semibold">{formatKz(d.yearIncome)}</div>
            <div className="mt-2 h-1.5 rounded bg-slate-100"><div className="h-1.5 rounded bg-brand-600" style={{ width: `${Math.min(100, (d.yearIncome / d.yearTarget) * 100)}%` }} /></div>
            <div className="mt-1 text-xs text-slate-500">{Math.round((d.yearIncome / d.yearTarget) * 100)}% da meta</div>
          </Card>
        )}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-semibold">Antiguidade da dívida</h3>
          <Table head={['Atraso', 'Valor']}>
            {([['current', 'Por vencer'], ['d30', '1-30 dias'], ['d60', '31-60 dias'], ['d90', '61-90 dias'], ['over90', '+90 dias']] as const).map(([k, l]) => (
              <tr key={k}><Td>{l}</Td><Td className={`text-right ${k !== 'current' && d.aging[k] ? 'text-red-700' : ''}`}>{formatKz(d.aging[k])}</Td></tr>
            ))}
          </Table>
        </Card>
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-semibold">Maiores devedores</h3>
          {d.topDebtors.length ? <ul className="space-y-1 text-sm">{d.topDebtors.map((x) => <li key={x.id} className="flex justify-between"><Link to={`/clientes/${x.id}`} className="text-brand-600 hover:underline">{x.name}</Link><span>{formatKz(x.amount)}</span></li>)}</ul> : <p className="text-sm text-slate-500">Sem dívidas.</p>}
        </Card>
      </div>
    </div>
  );
}

function Receivables({ initialStatus }: { initialStatus: string }) {
  const { can } = useAuth();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState(initialStatus);
  const list = useApi<Page<Rec> & { totals: { amount: number; paid: number } }>(`/finance/receivables${toQuery({ page, status })}`);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select className="w-56" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="OPEN_ALL">Por receber</option>
          <option value="OVERDUE">Em atraso</option>
          <option value="PAID">Pagas</option>
          <option value="">Todas</option>
        </Select>
        {list.data && <span className="text-sm text-slate-600">Total {formatKz(list.data.totals.amount)} · recebido {formatKz(list.data.totals.paid)} · <b>saldo {formatKz(list.data.totals.amount - list.data.totals.paid)}</b></span>}
        {can('finance.create') && <Button className="ml-auto" variant="secondary" onClick={() => setCreating(true)}>Conta manual</Button>}
      </div>
      <Alert>{list.error}</Alert>
      <Card>
        <Table head={['Cliente', 'Documento', 'Vencimento', 'Valor', 'Recebido', 'Saldo', 'Estado']} empty={list.data?.items.length === 0}>
          {list.data?.items.map((r) => (
            <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(r.id)}>
              <Td className="font-medium">{r.clientName}</Td><Td>{r.description}</Td><Td>{r.dueDate ? formatDate(r.dueDate) : '-'}</Td>
              <Td className="text-right">{formatKz(r.amount)}</Td><Td className="text-right">{formatKz(r.paid)}</Td><Td className="text-right font-medium">{formatKz(r.balance)}</Td>
              <Td><Badge tone={tone(r.status)}>{RECEIVABLE_STATUS[r.status]}</Badge></Td>
            </tr>
          ))}
        </Table>
        {list.data && <Pagination {...list.data} onPage={setPage} />}
      </Card>
      {open && <ReceivableModal id={open} onClose={() => setOpen(null)} onChanged={list.reload} />}
      {creating && <NewReceivable onClose={() => setCreating(false)} onSaved={() => { setCreating(false); list.reload(); }} />}
    </>
  );
}

function ReceivableModal({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const r = useApi<RecDetail>(`/finance/receivables/${id}`);
  const [f, setF] = useState({ amount: '', method: 'TRANSFER', paidAt: localDate(), reference: '' });
  const [error, setError] = useState('');
  const [cancelling, setCancelling] = useState<string | null>(null);
  const d = r.data;
  const pay = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api(`/finance/receivables/${id}/payments`, { method: 'POST', body: { ...f, amount: Number(f.amount || d!.balance) } });
      setF({ ...f, amount: '', reference: '' });
      setError('');
      r.reload();
      onChanged();
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <Modal open title={d ? `${d.description}` : 'Conta a receber'} onClose={onClose}>
      {!d ? <div className="text-slate-500">{r.error ?? 'A carregar…'}</div> : (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3 text-sm">
            <div><div className="text-xs text-slate-500">Valor</div>{formatKz(d.amount)}</div>
            <div><div className="text-xs text-slate-500">Recebido</div>{formatKz(d.paid)}</div>
            <div><div className="text-xs text-slate-500">Saldo</div><b>{formatKz(d.balance)}</b></div>
            <div><div className="text-xs text-slate-500">Vencimento</div>{d.dueDate ? formatDate(d.dueDate) : '-'}</div>
            <div><div className="text-xs text-slate-500">Estado</div><Badge tone={tone(d.status)}>{RECEIVABLE_STATUS[d.status]}</Badge></div>
          </div>
          <div>
            <h4 className="mb-1 text-sm font-semibold">Pagamentos</h4>
            {d.payments.length === 0 && <p className="text-sm text-slate-500">Nenhum.</p>}
            <ul className="divide-y divide-slate-100 text-sm">
              {d.payments.map((p) => (
                <li key={p.id} className={`flex items-center justify-between py-1.5 ${p.cancelledAt ? 'text-slate-400 line-through' : ''}`}>
                  <span>{formatDate(p.paidAt)} · {PAYMENT_METHODS[p.method]}{p.reference && ` · ${p.reference}`}</span>
                  <span className="flex items-center gap-3">{formatKz(p.amount)}{!p.cancelledAt && can('finance.delete') && <button className="text-xs text-red-600 no-underline hover:underline" onClick={() => setCancelling(p.id)}>Anular</button>}</span>
                </li>
              ))}
            </ul>
          </div>
          {d.balance > 0 && can('finance.create') && (
            <form onSubmit={pay} className="space-y-3 rounded-lg bg-slate-50 p-3">
              <h4 className="text-sm font-semibold">Registar pagamento</h4>
              <Alert>{error}</Alert>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Valor (Kz)"><Input type="number" min={1} max={d.balance} step={1} placeholder={String(d.balance)} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
                <Field label="Data"><Input type="date" required value={f.paidAt} onChange={(e) => setF({ ...f, paidAt: e.target.value })} /></Field>
                <Field label="Método"><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{Object.entries(PAYMENT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                <Field label="Referência"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
              </div>
              <Button type="submit">Registar {f.amount ? formatKz(Number(f.amount)) : `saldo (${formatKz(d.balance)})`}</Button>
            </form>
          )}
        </div>
      )}
      {cancelling && <ConfirmModal title="Anular pagamento" danger message="O saldo em dívida é reposto e a receita correspondente é removida." onClose={() => setCancelling(null)} onConfirm={async () => { await api(`/finance/payments/${cancelling}/cancel`, { method: 'POST' }); r.reload(); onChanged(); }} />}
    </Modal>
  );
}

function NewReceivable({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [client, setClient] = useState<{ id: string; name: string } | null>(null);
  const [f, setF] = useState({ description: '', amount: '', dueDate: '' });
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!client) return setError('Seleccione o cliente');
    try {
      await api('/finance/receivables', { method: 'POST', body: { ...f, clientId: client.id, dueDate: f.dueDate || null } });
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <Modal open title="Conta a receber manual" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Alert>{error}</Alert>
        <p className="text-xs text-slate-500">Para dívidas anteriores à plataforma ou facturadas fora dela. Facturas emitidas pela plataforma criam a conta automaticamente.</p>
        <Field label="Cliente"><ClientSelect value={client} onChange={setClient} /></Field>
        <Field label="Descrição"><Input required value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="ex.: Factura FT 2025/123" /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Valor (Kz)"><Input type="number" min={1} step={1} required value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Vencimento"><Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        </div>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button><Button type="submit">Criar</Button></div>
      </form>
    </Modal>
  );
}

// ─── Fornecedores e prestadores de serviço ───

type Kind = 'SUPPLIER' | 'PROVIDER';
type Supplier = { id: string; name: string; nif: string | null; phone: string | null; email: string | null; address: string | null; notes: string | null; kind: keyof typeof SUPPLIER_KIND; balance: number; overdue: number };
const WHO = { SUPPLIER: { one: 'fornecedor', many: 'Fornecedores', pick: 'Fornecedor…' }, PROVIDER: { one: 'prestador de serviço', many: 'Prestadores de serviço', pick: 'Prestador…' } } as const;
type Payable = Omit<Rec, 'clientId' | 'clientName' | 'invoice'> & { date: string; reference: string | null; supplier: { id: string; name: string }; category: { name: string } };
type PayableDetail = Payable & { payments: RecDetail['payments'] };
const SupplierPick = ({ kind, ...p }: { kind: Kind; value: Opt | null; onChange: (o: Opt | null) => void }) => (
  <SearchSelect<Supplier> key={kind} path={`/finance/suppliers?kind=${kind}`} map={(s) => ({ id: s.id, label: s.name, hint: s.nif })} placeholder={WHO[kind].pick} {...p} />
);

function Payables({ kind }: { kind: Kind }) {
  const who = WHO[kind];
  const { can } = useAuth();
  const [view, setView] = useState<'debts' | 'suppliers'>('debts');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('OPEN_ALL');
  const [supplier, setSupplier] = useState<Opt | null>(null);
  const list = useApi<Page<Payable> & { totals: { amount: number; paid: number } }>(view === 'debts' ? `/finance/payables${toQuery({ page, status, kind, supplierId: supplier?.id })}` : null);
  const sups = useApi<Page<Supplier>>(view === 'suppliers' ? `/finance/suppliers${toQuery({ page, kind })}` : null);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  const go = (v: typeof view) => { setView(v); setPage(1); };
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select className="w-48" value={view} onChange={(e) => go(e.target.value as typeof view)}><option value="debts">{kind === 'SUPPLIER' ? 'Compras e dívidas' : 'Serviços e dívidas'}</option><option value="suppliers">{who.many}</option></Select>
        {view === 'debts' && (
          <>
            <Select className="w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="OPEN_ALL">Por pagar</option><option value="OVERDUE">Em atraso</option><option value="PAID">Pagas</option><option value="">Todas</option>
            </Select>
            <div className="w-64"><SupplierPick kind={kind} value={supplier} onChange={(o) => { setSupplier(o); setPage(1); }} /></div>
            {list.data && <span className="text-sm text-slate-600">Total {formatKz(list.data.totals.amount)} · pago {formatKz(list.data.totals.paid)} · <b>em dívida {formatKz(list.data.totals.amount - list.data.totals.paid)}</b></span>}
          </>
        )}
        {can('finance.create') && (
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" onClick={() => setEditing('new')}>Novo {who.one}</Button>
            <Button onClick={() => setCreating(true)}>{kind === 'SUPPLIER' ? 'Registar compra / dívida' : 'Registar serviço / dívida'}</Button>
          </div>
        )}
      </div>
      <Alert>{view === 'debts' ? list.error : sups.error}</Alert>
      {view === 'debts' ? (
        <Card>
          <Table head={[kind === 'SUPPLIER' ? 'Fornecedor' : 'Prestador', 'Descrição', 'Data', 'Vencimento', 'Valor', 'Pago', 'Saldo', 'Estado']} empty={list.data?.items.length === 0}>
            {list.data?.items.map((p) => (
              <tr key={p.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(p.id)}>
                <Td className="font-medium">{p.supplier.name}</Td>
                <Td>{p.description}{p.reference && <span className="ml-1 text-xs text-slate-500">({p.reference})</span>}<div className="text-xs text-slate-500">{p.category.name}</div></Td>
                <Td>{formatDate(p.date)}</Td><Td>{p.dueDate ? formatDate(p.dueDate) : '-'}</Td>
                <Td className="text-right">{formatKz(p.amount)}</Td><Td className="text-right">{formatKz(p.paid)}</Td><Td className="text-right font-medium">{formatKz(p.balance)}</Td>
                <Td><Badge tone={tone(p.status)}>{RECEIVABLE_STATUS[p.status]}</Badge></Td>
              </tr>
            ))}
          </Table>
          {list.data && <Pagination {...list.data} onPage={setPage} />}
        </Card>
      ) : (
        <Card>
          <Table head={['Nome', 'NIF', 'Contacto', 'Tipo', 'Em dívida', 'Em atraso', '']} empty={sups.data?.items.length === 0}>
            {sups.data?.items.map((s) => (
              <tr key={s.id}>
                <Td><button className="cursor-pointer font-medium text-brand-600 hover:underline" onClick={() => { setSupplier({ id: s.id, label: s.name }); go('debts'); setStatus(''); }}>{s.name}</button></Td>
                <Td>{s.nif ?? '-'}</Td><Td>{[s.phone, s.email].filter(Boolean).join(' · ') || '-'}</Td><Td className="text-xs text-slate-600">{SUPPLIER_KIND[s.kind]}</Td>
                <Td className="text-right font-medium">{formatKz(s.balance)}</Td><Td className={`text-right ${s.overdue ? 'text-red-700' : ''}`}>{formatKz(s.overdue)}</Td>
                <Td>{can('finance.edit') && <button className="cursor-pointer text-sm text-brand-600 hover:underline" onClick={() => setEditing(s)}>Editar</button>}</Td>
              </tr>
            ))}
          </Table>
          {sups.data && <Pagination {...sups.data} onPage={setPage} />}
        </Card>
      )}
      {open && <PayableModal id={open} onClose={() => setOpen(null)} onChanged={list.reload} />}
      {creating && <NewPayable kind={kind} initial={supplier} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); list.reload(); }} />}
      {editing && <SupplierForm kind={kind} s={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); sups.reload(); }} />}
    </>
  );
}

function SupplierForm({ kind, s, onClose, onSaved }: { kind: Kind; s: Supplier | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ kind: s?.kind ?? kind, name: s?.name ?? '', nif: s?.nif ?? '', phone: s?.phone ?? '', email: s?.email ?? '', address: s?.address ?? '', notes: s?.notes ?? '' });
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api(s ? `/finance/suppliers/${s.id}` : '/finance/suppliers', { method: s ? 'PATCH' : 'POST', body: f });
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <Modal open title={s ? `Editar ${s.name}` : `Novo ${WHO[kind].one}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Alert>{error}</Alert>
        <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
          <Field label="Nome"><Input required value={f.name} onChange={set('name')} /></Field>
          <Field label="Tipo"><Select value={f.kind} onChange={set('kind')}>{Object.entries(SUPPLIER_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        </div>
        {s && f.kind !== s.kind && f.kind !== 'BOTH' && <p className="text-xs text-slate-500">As dívidas desta entidade passam para o separador {f.kind === 'SUPPLIER' ? 'Fornecedores' : 'Prestadores de serviço (excepto as de compras de stock)'}.</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="NIF"><Input value={f.nif} onChange={set('nif')} /></Field>
          <Field label="Telefone"><Input value={f.phone} onChange={set('phone')} /></Field>
          <Field label="Email"><Input type="email" value={f.email} onChange={set('email')} /></Field>
          <Field label="Morada"><Input value={f.address} onChange={set('address')} /></Field>
        </div>
        <Field label="Notas (serviço prestado, IBAN…)"><Textarea value={f.notes} onChange={set('notes')} /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button><Button type="submit">Guardar</Button></div>
      </form>
    </Modal>
  );
}

function NewPayable({ kind, initial, onClose, onSaved }: { kind: Kind; initial: Opt | null; onClose: () => void; onSaved: () => void }) {
  const lines = useBusinessLines();
  const cats = useApi<{ id: string; name: string; type: string; active: boolean }[]>('/finance/categories');
  const [supplier, setSupplier] = useState<Opt | null>(initial);
  const [f, setF] = useState({ categoryId: '', description: '', reference: '', amount: '', date: localDate(), dueDate: '', businessLineId: '' });
  const [paidNow, setPaidNow] = useState<{ method: string } | null>(null);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!supplier) return setError(`Seleccione o ${WHO[kind].one}`);
    try {
      await api('/finance/payables', { method: 'POST', body: { ...f, kind, supplierId: supplier.id, dueDate: paidNow ? null : f.dueDate || null, paidNow } });
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <Modal open title={kind === 'SUPPLIER' ? 'Compra / dívida a fornecedor' : 'Serviço / dívida a prestador'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Alert>{error}</Alert>
        <Field label={kind === 'SUPPLIER' ? 'Fornecedor' : 'Prestador de serviço'}><SupplierPick kind={kind} value={supplier} onChange={setSupplier} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Descrição"><Input required value={f.description} onChange={set('description')} placeholder="ex.: Serviço de vigilância - Novembro" /></Field>
          <Field label="N.º da factura do fornecedor"><Input value={f.reference} onChange={set('reference')} /></Field>
          <Field label="Categoria de despesa"><Select required value={f.categoryId} onChange={set('categoryId')}><option value="">-</option>{cats.data?.filter((c) => c.type === 'EXPENSE' && c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label="Linha de negócio"><Select value={f.businessLineId} onChange={set('businessLineId')}><option value="">-</option>{lines.data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
          <Field label="Valor (Kz)"><Input type="number" min={1} step={1} required value={f.amount} onChange={set('amount')} /></Field>
          <Field label="Data"><Input type="date" required value={f.date} onChange={set('date')} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!paidNow} onChange={(e) => setPaidNow(e.target.checked ? { method: 'TRANSFER' } : null)} /> Pago no acto (regista já o pagamento e a despesa)</label>
        {paidNow ? (
          <Field label="Método de pagamento"><Select value={paidNow.method} onChange={(e) => setPaidNow({ method: e.target.value })}>{Object.entries(PAYMENT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        ) : (
          <Field label="Vencimento"><Input type="date" value={f.dueDate} onChange={set('dueDate')} /></Field>
        )}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button><Button type="submit">Registar</Button></div>
      </form>
    </Modal>
  );
}

function PayableModal({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const r = useApi<PayableDetail>(`/finance/payables/${id}`);
  const [f, setF] = useState({ amount: '', method: 'TRANSFER', paidAt: localDate(), reference: '' });
  const [error, setError] = useState('');
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const d = r.data;
  const pay = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api(`/finance/payables/${id}/payments`, { method: 'POST', body: { ...f, amount: Number(f.amount || d!.balance) } });
      setF({ ...f, amount: '', reference: '' });
      setError('');
      r.reload();
      onChanged();
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <Modal open title={d ? `${d.supplier.name} - ${d.description}` : 'Dívida'} onClose={onClose}>
      {!d ? <div className="text-slate-500">{r.error ?? 'A carregar…'}</div> : (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3 text-sm">
            <div><div className="text-xs text-slate-500">Valor</div>{formatKz(d.amount)}</div>
            <div><div className="text-xs text-slate-500">Pago</div>{formatKz(d.paid)}</div>
            <div><div className="text-xs text-slate-500">Em dívida</div><b>{formatKz(d.balance)}</b></div>
            <div><div className="text-xs text-slate-500">Data</div>{formatDate(d.date)}</div>
            <div><div className="text-xs text-slate-500">Vencimento</div>{d.dueDate ? formatDate(d.dueDate) : '-'}</div>
            <div><div className="text-xs text-slate-500">Estado</div><Badge tone={tone(d.status)}>{RECEIVABLE_STATUS[d.status]}</Badge></div>
            <div className="col-span-3"><div className="text-xs text-slate-500">Categoria{d.reference && ' · Factura'}</div>{d.category.name}{d.reference && ` · ${d.reference}`}</div>
          </div>
          <div>
            <h4 className="mb-1 text-sm font-semibold">Pagamentos</h4>
            {d.payments.length === 0 && <p className="text-sm text-slate-500">Nenhum.</p>}
            <ul className="divide-y divide-slate-100 text-sm">
              {d.payments.map((p) => (
                <li key={p.id} className={`flex items-center justify-between py-1.5 ${p.cancelledAt ? 'text-slate-400 line-through' : ''}`}>
                  <span>{formatDate(p.paidAt)} · {PAYMENT_METHODS[p.method]}{p.reference && ` · ${p.reference}`}</span>
                  <span className="flex items-center gap-3">{formatKz(p.amount)}{!p.cancelledAt && can('finance.delete') && <button className="text-xs text-red-600 no-underline hover:underline" onClick={() => setCancelling(p.id)}>Anular</button>}</span>
                </li>
              ))}
            </ul>
          </div>
          {d.balance > 0 && can('finance.create') && (
            <form onSubmit={pay} className="space-y-3 rounded-lg bg-slate-50 p-3">
              <h4 className="text-sm font-semibold">Registar pagamento</h4>
              <Alert>{error}</Alert>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Valor (Kz)"><Input type="number" min={1} max={d.balance} step={1} placeholder={String(d.balance)} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
                <Field label="Data"><Input type="date" required value={f.paidAt} onChange={(e) => setF({ ...f, paidAt: e.target.value })} /></Field>
                <Field label="Método"><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{Object.entries(PAYMENT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                <Field label="Referência"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
              </div>
              <Button type="submit">Pagar {f.amount ? formatKz(Number(f.amount)) : `saldo (${formatKz(d.balance)})`}</Button>
            </form>
          )}
          {can('finance.delete') && !d.payments.some((p) => !p.cancelledAt) && <Button variant="danger" onClick={() => setRemoving(true)}>Eliminar dívida</Button>}
        </div>
      )}
      {cancelling && <ConfirmModal title="Anular pagamento" danger message="O valor volta a ficar em dívida e a despesa correspondente é removida." onClose={() => setCancelling(null)} onConfirm={async () => { await api(`/finance/supplier-payments/${cancelling}/cancel`, { method: 'POST' }); r.reload(); onChanged(); }} />}
      {removing && <ConfirmModal title="Eliminar dívida" danger message="Registo lançado por engano? A dívida deixa de aparecer." onClose={() => setRemoving(false)} onConfirm={async () => { await api(`/finance/payables/${id}`, { method: 'DELETE' }); onChanged(); onClose(); }} />}
    </Modal>
  );
}

type Entry = { id: string; type: 'INCOME' | 'EXPENSE'; amount: number; date: string; description: string; nature: keyof typeof EXPENSE_NATURE | null; recurrence: keyof typeof RECURRENCE | null; recurringFromId: string | null; department: string | null; paymentId: string | null; supplierPaymentId: string | null; salaryPaymentId: string | null; salaryLoanId: string | null; category: { name: string }; businessLineId: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED'; decisionNote: string | null };
const ENTRY_STATUS = { PENDING: 'Por aprovar', APPROVED: 'Aprovada', REJECTED: 'Rejeitada' } as const;
/** Receitas e despesas; com `expenses`: só despesas (fixas/variáveis), pedidas por departamento e aprovadas pelo gestor. */
function Entries({ pendingOnly, expenses }: { pendingOnly: boolean; expenses?: boolean }) {
  const { can } = useAuth();
  const lines = useBusinessLines();
  const cats = useApi<{ id: string; name: string; type: string; active: boolean }[]>('/finance/categories');
  const departments = useApi<string[]>(expenses ? '/finance/departments' : null);
  const [page, setPage] = useState(1);
  const monthStart = monthStartDate();
  const blank = { nature: '', department: '' };
  const [f, setF] = useState(pendingOnly ? { type: 'EXPENSE', status: 'PENDING', from: '', to: '', businessLineId: '', ...blank } : { type: expenses ? 'EXPENSE' : '', status: '', from: monthStart, to: localDate(), businessLineId: '', ...blank });
  const [rejecting, setRejecting] = useState<Entry | null>(null);
  const list = useApi<Page<Entry> & { totals: { income: number; expense: number; net: number; fixed: number; variable: number; pending: number } }>(`/finance/entries${toQuery({ page, ...f, from: f.from && `${f.from}T00:00:00Z`, to: f.to && `${f.to}T00:00:00Z` })}`);
  const [form, setForm] = useState({ type: 'EXPENSE', categoryId: '', amount: '', date: localDate(), description: '', businessLineId: '', nature: 'VARIABLE', recurrence: 'MONTHLY', department: '' });
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setPage(1); };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/finance/entries', { method: 'POST', body: { ...form, recurrence: form.nature === 'FIXED' ? form.recurrence : null } });
      setForm({ ...form, amount: '', description: '' });
      setError(form.type === 'EXPENSE' && !can('finance.approve') ? 'Despesa registada: fica por aprovar e só conta nos totais depois de aprovada.' : '');
      list.reload();
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-5">
        {expenses ? (
          <>
            <Select value={f.nature} onChange={set('nature')}><option value="">Fixas e variáveis</option>{Object.entries(EXPENSE_NATURE).map(([k, v]) => <option key={k} value={k}>{v}s</option>)}</Select>
            <Select value={f.department} onChange={set('department')}><option value="">Todos os departamentos</option>{departments.data?.map((d) => <option key={d}>{d}</option>)}</Select>
          </>
        ) : (
          <Select value={f.type} onChange={set('type')}><option value="">Receitas e despesas</option><option value="INCOME">Receitas</option><option value="EXPENSE">Despesas</option></Select>
        )}
        <Select value={f.status} onChange={set('status')}><option value="">Todos os estados</option>{Object.entries(ENTRY_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
        <Input type="date" value={f.from} onChange={set('from')} />
        <Input type="date" value={f.to} onChange={set('to')} />
        {!expenses && <Select value={f.businessLineId} onChange={set('businessLineId')}><option value="">Todas as linhas</option>{lines.data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>}
      </div>
      {list.data && expenses && (
        <div className="grid gap-4 sm:grid-cols-4">
          <Card className="p-4"><div className="text-xs text-slate-500">Fixas (aprovadas)</div><div className="text-xl font-semibold">{formatKz(list.data.totals.fixed)}</div></Card>
          <Card className="p-4"><div className="text-xs text-slate-500">Variáveis (aprovadas)</div><div className="text-xl font-semibold">{formatKz(list.data.totals.variable)}</div></Card>
          <Card className="p-4"><div className="text-xs text-slate-500">Total aprovado</div><div className="text-xl font-semibold">{formatKz(list.data.totals.expense)}</div></Card>
          <Card className="p-4"><div className="text-xs text-slate-500">Pedidos por aprovar</div><div className={`text-xl font-semibold ${list.data.totals.pending ? 'text-amber-700' : ''}`}>{formatKz(list.data.totals.pending)}</div></Card>
        </div>
      )}
      {list.data && !expenses && (
        <div className="grid gap-4 sm:grid-cols-3">
          <Card className="p-4"><div className="text-xs text-slate-500">Receitas</div><div className="text-xl font-semibold">{formatKz(list.data.totals.income)}</div></Card>
          <Card className="p-4"><div className="text-xs text-slate-500">Despesas (aprovadas)</div><div className="text-xl font-semibold">{formatKz(list.data.totals.expense)}</div></Card>
          <Card className="p-4"><div className="text-xs text-slate-500">Resultado</div><div className={`text-xl font-semibold ${list.data.totals.net < 0 ? 'text-red-700' : ''}`}>{formatKz(list.data.totals.net)}</div></Card>
        </div>
      )}
      {can('finance.create') && (
        <Card className="p-4">
          {expenses && <h3 className="mb-3 text-sm font-semibold">{can('finance.approve') ? 'Registar despesa' : 'Pedido de despesa (fica por aprovar pelo gestor)'}</h3>}
          <form onSubmit={add} className="grid items-end gap-3 sm:grid-cols-3 lg:grid-cols-7">
            {expenses ? (
              <>
                <Field label="Natureza"><Select value={form.nature} onChange={(e) => setForm({ ...form, nature: e.target.value })}>{Object.entries(EXPENSE_NATURE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                {form.nature === 'FIXED' && <Field label="Repete"><Select value={form.recurrence} onChange={(e) => setForm({ ...form, recurrence: e.target.value })}>{Object.entries(RECURRENCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>}
                <Field label="Departamento"><Select value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })}><option value="">-</option>{departments.data?.map((d) => <option key={d}>{d}</option>)}</Select></Field>
              </>
            ) : (
              <Field label="Tipo"><Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value, categoryId: '' })}><option value="EXPENSE">Despesa</option><option value="INCOME">Receita</option></Select></Field>
            )}
            <Field label="Categoria"><Select required value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}><option value="">-</option>{cats.data?.filter((c) => c.type === form.type && c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Valor (Kz)"><Input type="number" min={1} step={1} required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
            <Field label="Data"><Input type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
            {!expenses && <Field label="Linha"><Select value={form.businessLineId} onChange={(e) => setForm({ ...form, businessLineId: e.target.value })}><option value="">-</option>{lines.data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
            <Field label="Descrição"><Input required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
            <Button type="submit">Registar</Button>
          </form>
          {expenses && form.nature === 'FIXED' && <p className="mt-2 text-xs text-slate-500">Depois de aprovada, a plataforma cria sozinha o pedido de cada período ({RECURRENCE[form.recurrence as keyof typeof RECURRENCE].toLowerCase()}), para aprovar.</p>}
          <div className="mt-2"><Alert>{error}</Alert></div>
        </Card>
      )}
      <Card>
        <Table head={['Data', expenses ? 'Natureza' : 'Tipo', 'Categoria', 'Descrição', 'Valor', 'Estado', '']} empty={list.data?.items.length === 0}>
          {list.data?.items.map((e) => (
            <tr key={e.id} className={e.status === 'REJECTED' ? 'text-slate-400' : ''}>
              <Td>{formatDate(e.date)}</Td>
              <Td>{expenses ? <>{e.nature ? EXPENSE_NATURE[e.nature] : '-'}{e.recurrence && <div className="text-xs text-slate-500">{RECURRENCE[e.recurrence]}</div>}{e.recurringFromId && <div className="text-xs text-slate-400">repetição</div>}</> : e.type === 'INCOME' ? <Badge tone="green">Receita</Badge> : <Badge tone="red">Despesa</Badge>}</Td>
              <Td>{e.category.name}{e.department && <div className="text-xs text-slate-500">{e.department}</div>}</Td><Td>{e.description}{(e.paymentId || e.supplierPaymentId || e.salaryPaymentId || e.salaryLoanId) && <span className="ml-1 text-xs text-slate-400">(automático)</span>}{e.decisionNote && <div className="text-xs text-slate-500">{e.decisionNote}</div>}</Td>
              <Td className="text-right">{formatKz(e.amount)}</Td>
              <Td>{e.status !== 'APPROVED' && <Badge tone={e.status === 'PENDING' ? 'amber' : 'red'}>{ENTRY_STATUS[e.status]}</Badge>}</Td>
              <Td className="whitespace-nowrap">
                {can('finance.approve') && e.status === 'PENDING' && (
                  <div className="flex gap-2">
                    <Button className="min-h-8 px-3 py-1" onClick={async () => { try { await api(`/finance/entries/${e.id}/decision`, { method: 'POST', body: { status: 'APPROVED' } }); list.reload(); } catch (err) { setError(errMsg(err)); } }}>Aprovar</Button>
                    <Button variant="secondary" className="min-h-8 px-3 py-1" onClick={() => setRejecting(e)}>Rejeitar</Button>
                  </div>
                )}
              </Td>
            </tr>
          ))}
        </Table>
        {list.data && <Pagination {...list.data} onPage={setPage} />}
      </Card>
      {rejecting && <ConfirmModal danger title="Rejeitar despesa" label="Motivo" required onClose={() => setRejecting(null)}
        onConfirm={async (note) => { await api(`/finance/entries/${rejecting.id}/decision`, { method: 'POST', body: { status: 'REJECTED', note } }); list.reload(); }} />}
    </div>
  );
}

type Comm = { id: string; userId: string; userName?: string; period: string; sourceType: string; baseAmount: number; amount: number; status: keyof typeof COMMISSION_STATUS; rule: { name: string } | null };
function Commissions() {
  const { can } = useAuth();
  const users = useUserOptions();
  const [period, setPeriod] = useState(localDate().slice(0, 7));
  const [userId, setUserId] = useState('');
  const list = useApi<{ items: Comm[]; summary: { userId: string; name: string; count: number; base: number; amount: number; approved: number; paid: number }[] }>(`/finance/commissions${toQuery({ period, userId })}`);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string }>();
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMsg({ tone: 'success', text: ok });
      list.reload();
    } catch (e) {
      setMsg({ tone: 'error', text: errMsg(e) });
    }
  };
  const ids = (status: string) => list.data?.items.filter((c) => c.status === status).map((c) => c.id) ?? [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Período"><Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
        {can('finance.viewAll') && <Field label="Comercial"><Select value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">Todos</option>{users.data?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>}
        {can('finance.edit') && <Button variant="secondary" onClick={() => act(() => api('/finance/commissions/calculate', { method: 'POST', body: { period } }), 'Comissões recalculadas (aprovadas e pagas não são alteradas).')}>Calcular período</Button>}
        {can('finance.approve') && ids('CALCULATED').length > 0 && <Button onClick={() => act(() => api('/finance/commissions/status', { method: 'POST', body: { ids: ids('CALCULATED'), status: 'APPROVED' } }), 'Comissões aprovadas.')}>Aprovar todas ({ids('CALCULATED').length})</Button>}
        {can('finance.approve') && ids('APPROVED').length > 0 && <Button onClick={() => act(() => api('/finance/commissions/status', { method: 'POST', body: { ids: ids('APPROVED'), status: 'PAID' } }), 'Marcadas como pagas.')}>Marcar pagas ({ids('APPROVED').length})</Button>}
      </div>
      <Alert tone={msg?.tone}>{msg?.text ?? list.error}</Alert>
      <Card>
        <Table head={['Comercial', 'Documentos', 'Base', 'Comissão', 'Aprovada', 'Paga']} empty={list.data?.summary.length === 0}>
          {list.data?.summary.map((s) => (
            <tr key={s.userId}><Td className="font-medium">{s.name}</Td><Td className="text-right">{s.count}</Td><Td className="text-right">{formatKz(s.base)}</Td><Td className="text-right font-semibold">{formatKz(s.amount)}</Td><Td className="text-right">{formatKz(s.approved)}</Td><Td className="text-right">{formatKz(s.paid)}</Td></tr>
          ))}
        </Table>
      </Card>
      <Card>
        <Table head={['Comercial', 'Origem', 'Regra', 'Base', 'Comissão', 'Estado']} empty={list.data?.items.length === 0}>
          {list.data?.items.map((c) => (
            <tr key={c.id}><Td>{c.userName}</Td><Td>{c.sourceType === 'Invoice' ? 'Factura' : 'Recebimento'}</Td><Td>{c.rule?.name ?? '-'}</Td><Td className="text-right">{formatKz(c.baseAmount)}</Td><Td className="text-right">{formatKz(c.amount)}</Td><Td><Badge tone={c.status === 'PAID' ? 'green' : c.status === 'APPROVED' ? 'amber' : 'slate'}>{COMMISSION_STATUS[c.status]}</Badge></Td></tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
