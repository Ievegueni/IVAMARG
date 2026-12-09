import { ASSET_STATUS, formatDate, formatKz } from '@ivamarg/shared';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../app/auth';
import { Alert, Badge, Button, Card, ConfirmModal, Field, Input, Modal, PageHeader, Pagination, Select, Table, Td, Textarea } from '../../components/ui';
import { api, toQuery } from '../../lib/api';
import { errMsg, toDateInput } from '../../lib/format';
import { useAppSettings, useBusinessLines } from '../../lib/options';
import { useApi, type Page } from '../../lib/useApi';
import { DocumentsPanel } from '../documents/DocumentsPage';

type Asset = {
  id: string; number: string; name: string; category: string; serialNumber: string | null; location: string | null; responsible: string | null;
  acquiredAt: string | null; quantity: number; value: number; status: keyof typeof ASSET_STATUS; businessLineId: string | null; notes: string | null;
};
const tone = (s: string) => (s === 'IN_USE' ? 'green' : s === 'IN_REPAIR' ? 'amber' : s === 'WRITTEN_OFF' ? 'red' : 'slate');

/** Inventário de bens da empresa (património): máquinas, viaturas, equipamentos… */
export function AssetsPage() {
  const { can } = useAuth();
  const categories = useAppSettings().data?.assetCategories ?? [];
  const [page, setPage] = useState(1);
  const allLines = useBusinessLines().data ?? [];
  const lines = allLines.filter((l) => l.active);
  const lineName = (id: string | null) => (id && allLines.find((l) => l.id === id)?.name) || '-';
  const [f, setF] = useState({ search: '', category: '', status: '', businessLineId: '' });
  const list = useApi<Page<Asset> & { totalValue: number; totalUnits: number }>(`/stock/assets${toQuery({ page, ...f })}`);
  const [editing, setEditing] = useState<Asset | 'new' | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setPage(1); };
  return (
    <>
      <PageHeader title="Bens da empresa" actions={<div className="flex gap-2">
        {can('reports.view') && <Link to={`/relatorios?tipo=assets${f.businessLineId && f.businessLineId !== 'none' ? `&linha=${f.businessLineId}` : ''}`}><Button variant="secondary">Exportar (PDF/Excel)</Button></Link>}
        {can('stock.create') && <Button onClick={() => setEditing('new')}>Novo bem</Button>}
      </div>} />
      <div className="mb-4 grid gap-3 sm:grid-cols-5">
        <Input placeholder="Nome, n.º, série, localização, responsável…" value={f.search} onChange={set('search')} />
        <Select value={f.businessLineId} onChange={set('businessLineId')}><option value="">Todas as linhas</option>{lines.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}<option value="none">Sem linha</option></Select>
        <Select value={f.category} onChange={set('category')}><option value="">Todas as categorias</option>{categories.map((c) => <option key={c} value={c}>{c}</option>)}</Select>
        <Select value={f.status} onChange={set('status')}><option value="">Activos (sem abatidos)</option>{Object.entries(ASSET_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
        {list.data && <div className="self-center text-right text-sm text-slate-600">{list.data.totalUnits} {list.data.totalUnits === 1 ? 'bem' : 'bens'}{list.data.totalUnits !== list.data.total && ` em ${list.data.total} linhas`} · <b>{formatKz(list.data.totalValue)}</b></div>}
      </div>
      <Alert>{list.error}</Alert>
      <Card>
        <Table head={['N.º', 'Bem', 'Categoria', 'Linha', 'Localização', 'Responsável', 'Aquisição', 'Qtd', 'Valor', 'Estado']} empty={list.data?.items.length === 0}>
          {list.data?.items.map((a) => (
            <tr key={a.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setEditing(a)}>
              <Td className="font-mono text-xs">{a.number}</Td>
              <Td className="font-medium">{a.name}{a.serialNumber && <div className="text-xs font-normal text-slate-500">{a.serialNumber}</div>}</Td>
              <Td>{a.category}</Td><Td>{lineName(a.businessLineId)}</Td><Td>{a.location ?? '-'}</Td><Td>{a.responsible ?? '-'}</Td>
              <Td>{a.acquiredAt ? formatDate(a.acquiredAt) : '-'}</Td><Td className="text-center">{a.quantity}</Td><Td className="text-right">{formatKz(a.quantity * a.value)}{a.quantity > 1 && <div className="text-xs text-slate-500">{formatKz(a.value)} / un.</div>}</Td>
              <Td><Badge tone={tone(a.status)}>{ASSET_STATUS[a.status]}</Badge></Td>
            </tr>
          ))}
        </Table>
        {list.data && <Pagination {...list.data} onPage={setPage} />}
      </Card>
      {editing && <AssetForm asset={editing === 'new' ? null : editing} categories={categories} lines={lines} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />}
    </>
  );
}

function AssetForm({ asset, categories, lines, onClose, onSaved }: { asset: Asset | null; categories: string[]; lines: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const { can } = useAuth();
  const [f, setF] = useState({
    name: asset?.name ?? '', category: asset?.category ?? categories[0] ?? '', serialNumber: asset?.serialNumber ?? '', location: asset?.location ?? '', responsible: asset?.responsible ?? '',
    acquiredAt: toDateInput(asset?.acquiredAt), quantity: asset?.quantity ?? 1, value: asset?.value ?? 0, status: asset?.status ?? 'IN_USE', businessLineId: asset?.businessLineId ?? '', notes: asset?.notes ?? '',
  });
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState(false);
  const editable = asset ? can('stock.edit') : can('stock.create');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: k === 'value' || k === 'quantity' ? Number(e.target.value) : e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api(asset ? `/stock/assets/${asset.id}` : '/stock/assets', { method: asset ? 'PATCH' : 'POST', body: { ...f, acquiredAt: f.acquiredAt || null, businessLineId: f.businessLineId || null } });
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <Modal open wide title={asset ? `${asset.number} - ${asset.name}` : 'Novo bem'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Alert>{error}</Alert>
        <fieldset disabled={!editable} className="grid gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2"><Field label="Nome / descrição"><Input required value={f.name} onChange={set('name')} placeholder="ex.: Máquina de costura recta Juki" /></Field></div>
          <Field label="Categoria">
            <Select required value={f.category} onChange={set('category')}>
              {[...new Set([...categories, f.category].filter(Boolean))].map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Linha de negócio"><Select value={f.businessLineId} onChange={set('businessLineId')}><option value="">Sem linha (geral)</option>{lines.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
          <Field label="N.º de série / matrícula"><Input value={f.serialNumber} onChange={set('serialNumber')} /></Field>
          <Field label="Localização"><Input value={f.location} onChange={set('location')} placeholder="Fábrica, escritório, obra…" /></Field>
          <Field label="Responsável"><Input value={f.responsible} onChange={set('responsible')} /></Field>
          <Field label="Data de aquisição"><Input type="date" value={f.acquiredAt} onChange={set('acquiredAt')} /></Field>
          <Field label="Quantidade (unidades iguais)"><Input type="number" min={1} step={1} required value={f.quantity} onChange={set('quantity')} /></Field>
          <Field label={f.quantity > 1 ? `Valor por unidade (Kz) · total ${formatKz(f.quantity * f.value)}` : 'Valor de aquisição (Kz)'}><Input type="number" min={0} step={1} value={f.value} onChange={set('value')} /></Field>
          <Field label="Estado"><Select value={f.status} onChange={set('status')}>{Object.entries(ASSET_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <div className="sm:col-span-2"><Field label="Notas"><Textarea value={f.notes} onChange={set('notes')} /></Field></div>
        </fieldset>
        <div className="flex justify-between gap-2">
          {asset && can('stock.delete') ? <Button type="button" variant="danger" onClick={() => setRemoving(true)}>Eliminar</Button> : <span />}
          <div className="flex gap-2"><Button type="button" variant="secondary" onClick={onClose}>Fechar</Button>{editable && <Button type="submit">Guardar</Button>}</div>
        </div>
      </form>
      {asset && <div className="mt-6"><h3 className="mb-2 text-sm font-semibold">Documentos (factura, fotos, livrete, garantia…)</h3><DocumentsPanel entity="Asset" entityId={asset.id} /></div>}
      {removing && asset && <ConfirmModal danger title="Eliminar bem" message="Use o estado 'Abatido' para bens vendidos ou inutilizados; eliminar é para registos feitos por engano." onClose={() => setRemoving(false)}
        onConfirm={async () => { await api(`/stock/assets/${asset.id}`, { method: 'DELETE' }); onSaved(); }} />}
    </Modal>
  );
}
