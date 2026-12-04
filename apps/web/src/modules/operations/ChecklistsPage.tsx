import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAuth } from '../../app/auth';
import { Alert, Button, Card, Input, PageHeader } from '../../components/ui';
import { api } from '../../lib/api';
import { errMsg } from '../../lib/format';
import { useApi } from '../../lib/useApi';

type Kind = 'obras' | 'furos' | 'limpeza' | 'jardinagem';
type Data = Record<Kind, { items: string[]; plannedVisits?: number }>;

const INFO: [Kind, string, string][] = [
  ['obras', 'Obras: fases iniciais', 'Criadas numa obra nova quando a proposta não traz fases. As obras existentes não mudam (as fases editam-se na própria obra).'],
  ['furos', 'Furos: etapas de execução', 'Criadas em cada furo novo. Os furos existentes não mudam (as etapas editam-se no próprio furo).'],
  ['limpeza', 'Limpeza: checklist das visitas', 'Itens a confirmar em cada visita de limpeza.'],
  ['jardinagem', 'Jardinagem: checklist das visitas', 'Itens a confirmar em cada visita de jardinagem.'],
];

/** Listas modelo dos serviços: editáveis por quem tem operations.edit. */
export function ChecklistsPage() {
  const data = useApi<Data>('/operations/checklists');
  return (
    <>
      <PageHeader title="Checklists dos serviços" />
      <Alert>{data.error}</Alert>
      <div className="grid gap-6 lg:grid-cols-2">
        {data.data && INFO.map(([kind, title, help]) => <ChecklistCard key={kind} kind={kind} title={title} help={help} value={data.data![kind]} onSaved={data.reload} />)}
      </div>
    </>
  );
}

function ChecklistCard({ kind, title, help, value, onSaved }: { kind: Kind; title: string; help: string; value: Data[Kind]; onSaved: () => void }) {
  const { can } = useAuth();
  const editable = can('operations.edit');
  const [items, setItems] = useState(value.items);
  const [novo, setNovo] = useState('');
  const [apply, setApply] = useState(true);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string }>();
  useEffect(() => setItems(value.items), [value.items]);
  const visits = value.plannedVisits;
  const changed = items.join('\n') !== value.items.join('\n');

  const move = (i: number, d: number) => { const n = [...items]; [n[i], n[i + d]] = [n[i + d], n[i]]; setItems(n); };
  const add = () => { if (novo.trim()) { setItems([...items, novo.trim()]); setNovo(''); } };
  const save = async () => {
    setMsg(undefined);
    try {
      const r = await api<{ updatedVisits: number }>(`/operations/checklists/${kind}`, { method: 'PUT', body: { items, applyToPlanned: visits ? apply : false } });
      setMsg({ tone: 'success', text: r.updatedVisits ? `Guardado. ${r.updatedVisits} visitas planeadas actualizadas.` : 'Guardado.' });
      onSaved();
    } catch (e) {
      setMsg({ tone: 'error', text: errMsg(e) });
    }
  };

  return (
    <Card className="p-6">
      <h2 className="font-semibold">{title}</h2>
      <p className="mb-4 text-xs text-slate-500">{help}</p>
      <div className="mb-3"><Alert tone={msg?.tone}>{msg?.text}</Alert></div>
      <ol className="space-y-1">
        {items.map((it, i) => (
          <li key={i} className="flex items-center gap-2">
            <span className="w-6 text-right text-xs text-slate-400">{i + 1}.</span>
            <Input disabled={!editable} value={it} onChange={(e) => setItems(items.map((x, j) => (j === i ? e.target.value : x)))} />
            {editable && (
              <div className="flex shrink-0">
                <button type="button" aria-label="Subir" disabled={i === 0} onClick={() => move(i, -1)} className="cursor-pointer p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"><ArrowUp size={16} /></button>
                <button type="button" aria-label="Descer" disabled={i === items.length - 1} onClick={() => move(i, 1)} className="cursor-pointer p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"><ArrowDown size={16} /></button>
                <button type="button" aria-label="Remover" onClick={() => setItems(items.filter((_, j) => j !== i))} className="cursor-pointer p-1 text-slate-400 hover:text-red-600"><X size={16} /></button>
              </div>
            )}
          </li>
        ))}
        {items.length === 0 && <li className="text-sm text-slate-500">Sem itens.</li>}
      </ol>
      {editable && (
        <>
          <div className="mt-3 flex gap-2">
            <Input placeholder="Novo item…" value={novo} onChange={(e) => setNovo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
            <Button type="button" variant="secondary" onClick={add}>Acrescentar</Button>
          </div>
          {!!visits && (
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={apply} onChange={(e) => setApply(e.target.checked)} />
              Aplicar também às {visits} visitas já planeadas (as realizadas não mudam)
            </label>
          )}
          <div className="mt-4 flex justify-end gap-2">
            {changed && <Button type="button" variant="secondary" onClick={() => setItems(value.items)}>Desfazer</Button>}
            <Button type="button" disabled={!changed || items.length === 0} onClick={save}>Guardar</Button>
          </div>
        </>
      )}
    </Card>
  );
}
