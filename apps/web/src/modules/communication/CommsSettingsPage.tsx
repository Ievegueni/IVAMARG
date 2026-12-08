import { AUTOMATION_RECIPIENT, AUTOMATION_TRIGGERS, CHANNELS, formatDateTime, TEMPLATE_VARIABLES, type Channel } from '@ivamarg/shared';
import { useState, type FormEvent } from 'react';
import { useAuth } from '../../app/auth';
import { Alert, Badge, Button, Card, Field, Input, Modal, PageHeader, Select, Table, Tabs, Td, Textarea } from '../../components/ui';
import { api } from '../../lib/api';
import { errMsg } from '../../lib/format';
import { useApi } from '../../lib/useApi';
import type { EmailAccount, WaAccount } from './InboxPage';

type Template = { id: string; name: string; channels: Channel[]; subject: string | null; body: string; waTemplateName: string | null; waLanguage: string; active: boolean };
type Automation = { id: string; name: string; trigger: keyof typeof AUTOMATION_TRIGGERS; channel: Channel; templateId: string; recipient: keyof typeof AUTOMATION_RECIPIENT; accountId: string | null; account: { name: string; department: string } | null; emailAccountId: string | null; emailAccount: { name: string; department: string } | null; active: boolean; template: { name: string } };

export function CommsSettingsPage() {
  const [tab, setTab] = useState<'numbers' | 'emails' | 'templates' | 'automations' | 'sandbox'>('numbers');
  return (
    <>
      <PageHeader title="Comunicação - números, emails, modelos e automações" />
      <Tabs value={tab} onChange={setTab} tabs={[['numbers', 'Números WhatsApp'], ['emails', 'Emails'], ['templates', 'Modelos de mensagem'], ['automations', 'Automações'], ['sandbox', 'Simulador (sandbox)']]} />
      {tab === 'numbers' && <Numbers />}
      {tab === 'emails' && <Emails />}
      {tab === 'templates' && <Templates />}
      {tab === 'automations' && <Automations />}
      {tab === 'sandbox' && <Simulator />}
    </>
  );
}

/** Um número WhatsApp Business (Cloud API) por departamento. */
function Numbers() {
  const { can } = useAuth();
  const list = useApi<WaAccount[]>('/communication/whatsapp-accounts');
  const [editing, setEditing] = useState<WaAccount | 'new' | null>(null);
  return (
    <Card>
      <div className="flex items-center justify-between gap-4 p-4">
        <p className="text-sm text-slate-500">Cada departamento tem o seu número. As conversas de um número só são vistas pelos administradores e pelos utilizadores desse departamento (Utilizadores → Departamento). Webhook da Meta: <code className="rounded bg-slate-100 px-1 text-xs">/api/webhooks/meta</code>, o mesmo para todos os números.</p>
        {can('backoffice.edit') && <Button className="shrink-0" onClick={() => setEditing('new')}>Novo número</Button>}
      </div>
      <Table head={['Departamento', 'Nome', 'Telefone', 'Phone number ID', 'Estado', '']} empty={list.data?.length === 0}>
        {list.data?.map((a) => (
          <tr key={a.id}>
            <Td className="font-medium">{a.department}</Td><Td>{a.name}</Td><Td>{a.displayPhone ?? '-'}</Td><Td className="font-mono text-xs">{a.phoneNumberId}</Td>
            <Td>{a.active ? <Badge tone="green">Activo</Badge> : <Badge>Inactivo</Badge>}</Td>
            <Td>{can('backoffice.edit') && <Button variant="secondary" onClick={() => setEditing(a)}>Editar</Button>}</Td>
          </tr>
        ))}
      </Table>
      {editing && <NumberForm a={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />}
    </Card>
  );
}

function NumberForm({ a, onClose, onSaved }: { a: WaAccount | null; onClose: () => void; onSaved: () => void }) {
  const departments = useApi<string[]>('/communication/departments');
  const [f, setF] = useState({ name: a?.name ?? '', department: a?.department ?? '', phoneNumberId: a?.phoneNumberId ?? '', displayPhone: a?.displayPhone ?? '', accessToken: '', active: a?.active ?? true });
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api(a ? `/communication/whatsapp-accounts/${a.id}` : '/communication/whatsapp-accounts', { method: a ? 'PATCH' : 'POST', body: f });
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <Modal open title={a ? `Número WhatsApp - ${a.name}` : 'Novo número WhatsApp'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Alert>{error}</Alert>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Departamento">
            <Input required list="wa-departments" value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} />
            <datalist id="wa-departments">{departments.data?.map((d) => <option key={d} value={d} />)}</datalist>
          </Field>
          <Field label="Nome"><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="ex.: Loja Unimarg" /></Field>
          <Field label="Telefone (para mostrar)"><Input value={f.displayPhone} onChange={(e) => setF({ ...f, displayPhone: e.target.value })} placeholder="+244 9xx xxx xxx" /></Field>
          <Field label="Phone number ID (Meta)"><Input required inputMode="numeric" value={f.phoneNumberId} onChange={(e) => setF({ ...f, phoneNumberId: e.target.value })} /></Field>
        </div>
        <Field label={a ? 'Token de acesso (deixe vazio para manter o actual)' : 'Token de acesso (permanente, do utilizador de sistema)'}><Input type="password" autoComplete="off" required={!a} value={f.accessToken} onChange={(e) => setF({ ...f, accessToken: e.target.value })} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Activo</label>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button><Button type="submit">Guardar</Button></div>
      </form>
    </Modal>
  );
}

/** Uma conta de email (SMTP) por departamento + a conta do sistema. */
function Emails() {
  const { can } = useAuth();
  const list = useApi<EmailAccount[]>('/communication/email-accounts');
  const [editing, setEditing] = useState<EmailAccount | 'new' | null>(null);
  const [testing, setTesting] = useState<EmailAccount | null>(null);
  const editable = can('backoffice.edit');
  return (
    <Card>
      <div className="flex items-center justify-between gap-4 p-4">
        <p className="text-sm text-slate-500">
          Cada departamento envia do seu email e, com a receção ligada, os emails que chegam à caixa aparecem na Caixa de entrada (verificação de minuto a minuto; nada é apagado nem marcado como lido no servidor).
           As conversas de email de uma conta só são vistas pelos administradores e pelos utilizadores desse departamento (Utilizadores → Departamento).
          A <strong>conta do sistema</strong> envia a recuperação de palavra-passe, os alertas e as notificações, e serve os departamentos sem conta própria.
        </p>
        {editable && <Button className="shrink-0" onClick={() => setEditing('new')}>Nova conta</Button>}
      </div>
      <Table head={['Departamento', 'Nome', 'Remetente', 'Servidor', 'Receção', 'Estado', '']} empty={list.data?.length === 0}>
        {list.data?.map((a) => (
          <tr key={a.id}>
            <Td className="font-medium">{a.department}{a.isDefault && <span className="ml-2"><Badge tone="amber">Sistema</Badge></span>}</Td>
            <Td>{a.name}</Td>
            <Td>{a.fromName && <span className="block">{a.fromName}</span>}<span className="text-xs text-slate-500">{a.fromEmail}</span></Td>
            <Td className="font-mono text-xs">{a.smtpHost}:{a.smtpPort}</Td>
            <Td className="text-xs">
              {!a.imapEnabled ? <span className="text-slate-400">Desligada</span>
                : a.imapError ? <span className="text-red-600" title={a.imapError}><Badge tone="red">Erro</Badge> <span className="block max-w-56 truncate">{a.imapError}</span></span>
                : a.imapCheckedAt ? <span><Badge tone="green">A receber</Badge><span className="block text-slate-500">vista {formatDateTime(a.imapCheckedAt)}</span></span>
                : <span className="text-slate-500">À espera da 1.ª leitura</span>}
            </Td>
            <Td>{a.active ? <Badge tone="green">Activa</Badge> : <Badge>Inactiva</Badge>}</Td>
            <Td>
              {editable && (
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => setEditing(a)}>Editar</Button>
                  <Button variant="secondary" onClick={() => setTesting(a)}>Testar</Button>
                </div>
              )}
            </Td>
          </tr>
        ))}
      </Table>
      {list.data?.length === 0 && <p className="px-4 pb-4 text-xs text-slate-500">Sem contas: os emails usam o SMTP do ficheiro de configuração do servidor, se existir.</p>}
      {editing && <EmailForm a={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />}
      {testing && <EmailTest a={testing} onClose={() => setTesting(null)} />}
    </Card>
  );
}

function EmailForm({ a, onClose, onSaved }: { a: EmailAccount | null; onClose: () => void; onSaved: () => void }) {
  const departments = useApi<string[]>('/communication/departments');
  const [f, setF] = useState({
    name: a?.name ?? '', department: a?.department ?? '', fromName: a?.fromName ?? '', fromEmail: a?.fromEmail ?? '',
    smtpHost: a?.smtpHost ?? '', smtpPort: String(a?.smtpPort ?? 587), smtpUser: a?.smtpUser ?? '', smtpPass: '',
    imapEnabled: a?.imapEnabled ?? false, imapHost: a?.imapHost ?? '', imapPort: String(a?.imapPort ?? 993), imapUser: a?.imapUser ?? '', imapPass: '',
    isDefault: a?.isDefault ?? false, active: a?.active ?? true,
  });
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const body = { ...f, smtpPort: Number(f.smtpPort), imapPort: Number(f.imapPort) };
      await api(a ? `/communication/email-accounts/${a.id}` : '/communication/email-accounts', { method: a ? 'PATCH' : 'POST', body });
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <Modal open title={a ? `Conta de email - ${a.name}` : 'Nova conta de email'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Alert>{error}</Alert>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Departamento">
            <Input required list="mail-departments" value={f.department} onChange={set('department')} placeholder="ex.: Loja Unimarg" />
            <datalist id="mail-departments">{departments.data?.map((d) => <option key={d} value={d} />)}</datalist>
          </Field>
          <Field label="Nome"><Input required value={f.name} onChange={set('name')} placeholder="ex.: Comercial Loja" /></Field>
          <Field label="Nome do remetente"><Input value={f.fromName} onChange={set('fromName')} placeholder="ex.: Ivamarg - Loja Unimarg" /></Field>
          <Field label="Email do remetente"><Input required type="email" value={f.fromEmail} onChange={set('fromEmail')} placeholder="loja@ivamarg.co.ao" /></Field>
          <Field label="Servidor SMTP"><Input required value={f.smtpHost} onChange={set('smtpHost')} placeholder="mail.ivamarg.co.ao" /></Field>
          <Field label="Porta (587 = STARTTLS, 465 = SSL)"><Input required inputMode="numeric" value={f.smtpPort} onChange={set('smtpPort')} /></Field>
          <Field label="Utilizador SMTP"><Input autoComplete="off" value={f.smtpUser} onChange={set('smtpUser')} placeholder="normalmente o próprio email" /></Field>
          <Field label={a?.hasPassword ? 'Palavra-passe (vazio = manter a actual)' : 'Palavra-passe'}><Input type="password" autoComplete="new-password" value={f.smtpPass} onChange={set('smtpPass')} /></Field>
        </div>
        <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3">
          <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={f.imapEnabled} onChange={(e) => setF({ ...f, imapEnabled: e.target.checked, imapHost: f.imapHost || (e.target.checked ? f.smtpHost : '') })} /> Receber emails (IMAP) na Caixa de entrada</label>
          {f.imapEnabled && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Servidor IMAP"><Input required value={f.imapHost} onChange={set('imapHost')} placeholder="mail.ivamarg.co.ao" /></Field>
              <Field label="Porta (993 = SSL)"><Input required inputMode="numeric" value={f.imapPort} onChange={set('imapPort')} /></Field>
              <Field label="Utilizador IMAP (vazio = o do SMTP)"><Input autoComplete="off" value={f.imapUser} onChange={set('imapUser')} /></Field>
              <Field label={a?.hasImapPassword ? 'Palavra-passe IMAP (vazio = manter a actual)' : 'Palavra-passe IMAP (vazio = a do SMTP)'}><Input type="password" autoComplete="new-password" value={f.imapPass} onChange={set('imapPass')} /></Field>
              <p className="text-xs text-slate-500 sm:col-span-2">Na primeira leitura entram os emails dos últimos 7 dias. Newsletters, respostas automáticas e devoluções ficam de fora.</p>
            </div>
          )}
        </fieldset>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isDefault} onChange={(e) => setF({ ...f, isDefault: e.target.checked })} /> Conta do sistema (palavra-passe, alertas, notificações e departamentos sem conta)</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Activa</label>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button><Button type="submit">Guardar</Button></div>
      </form>
    </Modal>
  );
}

function EmailTest({ a, onClose }: { a: EmailAccount; onClose: () => void }) {
  const { user } = useAuth();
  const [to, setTo] = useState(user?.email ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string }>();
  const testImap = async () => {
    setBusy(true);
    setMsg(undefined);
    try {
      const r = await api<{ messages: number }>(`/communication/email-accounts/${a.id}/test-imap`, { method: 'POST', body: {} });
      setMsg({ tone: 'success', text: `Receção OK: entrou na caixa (${r.messages} emails na caixa de entrada).` });
    } catch (err) {
      setMsg({ tone: 'error', text: errMsg(err) });
    } finally {
      setBusy(false);
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(undefined);
    try {
      await api(`/communication/email-accounts/${a.id}/test`, { method: 'POST', body: { to } });
      setMsg({ tone: 'success', text: `Email de teste enviado para ${to}. Confirme que chegou (veja também o spam).` });
    } catch (err) {
      setMsg({ tone: 'error', text: errMsg(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open title={`Testar - ${a.fromEmail}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Field label="Enviar para"><Input required type="email" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Fechar</Button>{a.imapEnabled && <Button type="button" variant="secondary" disabled={busy} onClick={testImap}>Testar receção</Button>}<Button type="submit" disabled={busy}>{busy ? 'A testar…' : 'Enviar teste'}</Button></div>
      </form>
    </Modal>
  );
}

function Templates() {
  const { can } = useAuth();
  const list = useApi<Template[]>('/communication/templates');
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  return (
    <Card>
      <div className="flex items-center justify-between p-4">
        <p className="text-sm text-slate-500">Variáveis: {Object.entries(TEMPLATE_VARIABLES).map(([k, v]) => <code key={k} title={v} className="mr-1 rounded bg-slate-100 px-1 text-xs">{`{{${k}}}`}</code>)}</p>
        {can('backoffice.edit') && <Button onClick={() => setEditing('new')}>Novo modelo</Button>}
      </div>
      <Table head={['Nome', 'Canais', 'Texto', 'WhatsApp (Meta)', '']}>
        {list.data?.map((t) => (
          <tr key={t.id} className={t.active ? '' : 'opacity-50'}>
            <Td className="font-medium">{t.name}</Td>
            <Td>{t.channels.map((c) => CHANNELS[c]).join(', ')}</Td>
            <Td className="max-w-md truncate text-slate-600">{t.body}</Td>
            <Td>{t.channels.includes('WHATSAPP') ? (t.waTemplateName ? <Badge tone="green">{t.waTemplateName}</Badge> : <Badge tone="amber">não aprovado</Badge>) : '-'}</Td>
            <Td className="text-right">{can('backoffice.edit') && <button className="text-brand-600 hover:underline" onClick={() => setEditing(t)}>Editar</button>}</Td>
          </tr>
        ))}
      </Table>
      {editing && <TemplateForm t={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />}
    </Card>
  );
}

function TemplateForm({ t, onClose, onSaved }: { t: Template | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: t?.name ?? '', channels: t?.channels ?? ['WHATSAPP'], subject: t?.subject ?? '', body: t?.body ?? '', waTemplateName: t?.waTemplateName ?? '', waLanguage: t?.waLanguage ?? 'pt_PT', active: t?.active ?? true });
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api(t ? `/communication/templates/${t.id}` : '/communication/templates', { method: t ? 'PATCH' : 'POST', body: f });
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <Modal open title={t ? 'Editar modelo' : 'Novo modelo'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Alert>{error}</Alert>
        <Field label="Nome"><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Canais">
          <div className="flex flex-wrap gap-3">
            {(Object.keys(CHANNELS) as Channel[]).map((c) => (
              <label key={c} className="flex items-center gap-1 text-sm"><input type="checkbox" checked={f.channels.includes(c)} onChange={(e) => setF({ ...f, channels: e.target.checked ? [...f.channels, c] : f.channels.filter((x) => x !== c) })} /> {CHANNELS[c]}</label>
            ))}
          </div>
        </Field>
        {f.channels.includes('EMAIL') && <Field label="Assunto (email)"><Input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>}
        <Field label="Texto"><Textarea rows={4} required value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
        {f.channels.includes('WHATSAPP') && (
          <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
            <Field label="Nome do template aprovado na Meta"><Input value={f.waTemplateName} onChange={(e) => setF({ ...f, waTemplateName: e.target.value })} placeholder="ex.: encomenda_pronta" /></Field>
            <Field label="Idioma"><Input value={f.waLanguage} onChange={(e) => setF({ ...f, waLanguage: e.target.value })} /></Field>
          </div>
        )}
        {f.channels.includes('WHATSAPP') && <p className="text-xs text-slate-500">Fora da janela de 24h o WhatsApp só aceita templates aprovados pela Meta. As variáveis são enviadas como parâmetros pela ordem em que aparecem no texto.</p>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Activo</label>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button><Button type="submit">Guardar</Button></div>
      </form>
    </Modal>
  );
}

function Automations() {
  const { can } = useAuth();
  const list = useApi<Automation[]>('/communication/automations');
  const templates = useApi<Template[]>('/communication/templates');
  const accounts = useApi<WaAccount[]>('/communication/whatsapp-accounts?mine=1');
  const emailAccounts = useApi<EmailAccount[]>('/communication/email-accounts?mine=1');
  const [f, setF] = useState({ name: '', trigger: 'ORDER_READY', channel: 'WHATSAPP', templateId: '', recipient: 'CLIENT', accountId: '', emailAccountId: '' });
  const [error, setError] = useState('');
  const editable = can('backoffice.edit');
  const save = async (path: string, method: 'POST' | 'PATCH', body: object) => {
    setError('');
    try {
      await api(path, { method, body });
      list.reload();
      return true;
    } catch (e) {
      setError(errMsg(e));
      return false;
    }
  };
  return (
    <Card>
      <div className="p-4"><Alert>{error}</Alert></div>
      {editable && (
        <form className="grid items-end gap-3 px-4 pb-4 sm:grid-cols-3 lg:grid-cols-6" onSubmit={async (e) => { e.preventDefault(); if (await save('/communication/automations', 'POST', f)) setF({ ...f, name: '' }); }}>
          <Field label="Nome"><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Quando"><Select value={f.trigger} onChange={(e) => setF({ ...f, trigger: e.target.value })}>{Object.entries(AUTOMATION_TRIGGERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Canal"><Select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{['WHATSAPP', 'SMS', 'EMAIL'].map((k) => <option key={k} value={k}>{CHANNELS[k as Channel]}</option>)}</Select></Field>
          <Field label="Modelo"><Select required value={f.templateId} onChange={(e) => setF({ ...f, templateId: e.target.value })}><option value="">-</option>{templates.data?.filter((t) => t.channels.includes(f.channel as Channel)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
          <Field label="Para"><Select value={f.recipient} onChange={(e) => setF({ ...f, recipient: e.target.value })}>{Object.entries(AUTOMATION_RECIPIENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          {f.channel === 'WHATSAPP' && (accounts.data?.length ?? 0) > 0 && (
            <Field label="Número (departamento)"><Select required value={f.accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}><option value="">-</option>{accounts.data!.map((a) => <option key={a.id} value={a.id}>{a.department} · {a.name}</option>)}</Select></Field>
          )}
          {f.channel === 'EMAIL' && (emailAccounts.data?.length ?? 0) > 0 && (
            <Field label="Email (departamento)"><Select value={f.emailAccountId} onChange={(e) => setF({ ...f, emailAccountId: e.target.value })}><option value="">Conta do sistema</option>{emailAccounts.data!.map((a) => <option key={a.id} value={a.id}>{a.department} · {a.fromEmail}</option>)}</Select></Field>
          )}
          <Button type="submit">Adicionar</Button>
        </form>
      )}
      <Table head={['Automação', 'Quando', 'Canal', 'Modelo', 'Para', 'Estado']} empty={list.data?.length === 0}>
        {list.data?.map((a) => (
          <tr key={a.id}>
            <Td className="font-medium">{a.name}</Td><Td>{AUTOMATION_TRIGGERS[a.trigger]}</Td><Td>{CHANNELS[a.channel]}{a.account && <span className="block text-xs text-slate-500">{a.account.department} · {a.account.name}</span>}{a.emailAccount && <span className="block text-xs text-slate-500">{a.emailAccount.department} · {a.emailAccount.name}</span>}</Td><Td>{a.template.name}</Td><Td>{AUTOMATION_RECIPIENT[a.recipient]}</Td>
            <Td>{editable ? <button onClick={() => save(`/communication/automations/${a.id}`, 'PATCH', { active: !a.active })}>{a.active ? <Badge tone="green">Activa</Badge> : <Badge>Inactiva</Badge>}</button> : a.active ? 'Activa' : 'Inactiva'}</Td>
          </tr>
        ))}
      </Table>
      <p className="p-4 text-xs text-slate-500">"Pagamento em atraso" dispara com o módulo financeiro. Alertas para a direcção por WhatsApp/SMS usam o telemóvel definido em cada utilizador.</p>
    </Card>
  );
}

/** Simula mensagens recebidas (mesmo processamento que o webhook Meta) enquanto as contas não estão aprovadas. */
function Simulator() {
  const accounts = useApi<WaAccount[]>('/communication/whatsapp-accounts?mine=1');
  const [f, setF] = useState({ channel: 'WHATSAPP', from: '', name: '', text: '', accountId: '' });
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string }>();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/communication/simulate-inbound', { method: 'POST', body: f });
      setMsg({ tone: 'success', text: 'Mensagem recebida simulada. Veja na Caixa de entrada.' });
      setF({ ...f, text: '' });
    } catch (err) {
      setMsg({ tone: 'error', text: errMsg(err) });
    }
  };
  return (
    <Card className="max-w-xl p-5">
      <p className="mb-4 text-sm text-slate-600">Enquanto a conta Meta não está aprovada, a comunicação corre em <b>modo sandbox</b>: os envios ficam registados mas não saem, e aqui pode simular mensagens recebidas. O canal tem de estar activo em Configurações → Funcionalidades.</p>
      <form onSubmit={submit} className="space-y-4">
        <Alert tone={msg?.tone}>{msg?.text}</Alert>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Canal"><Select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{['WHATSAPP', 'MESSENGER', 'INSTAGRAM'].map((k) => <option key={k} value={k}>{CHANNELS[k as Channel]}</option>)}</Select></Field>
          <Field label={f.channel === 'WHATSAPP' ? 'Telefone' : 'ID do remetente'}><Input required value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} placeholder={f.channel === 'WHATSAPP' ? '923 456 789' : 'psid-123'} /></Field>
        </div>
        {f.channel === 'WHATSAPP' && (accounts.data?.length ?? 0) > 0 && (
          <Field label="Recebida no número"><Select value={f.accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}><option value="">Número do .env (sem departamento)</option>{accounts.data!.map((a) => <option key={a.id} value={a.id}>{a.department} · {a.name}</option>)}</Select></Field>
        )}
        <Field label="Nome (perfil)"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Mensagem"><Textarea required value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} /></Field>
        <div className="flex flex-wrap gap-2">
          <Button type="submit">Simular recepção</Button>
          {f.channel === 'WHATSAPP' && <Button type="button" variant="secondary" onClick={async () => {
            try {
              await api('/communication/calls/simulate-incoming', { method: 'POST', body: { from: f.from } });
              setMsg({ tone: 'success', text: 'Chamada simulada: aparece a barra de chamada no topo (flag "Chamadas WhatsApp" activa).' });
            } catch (err) {
              setMsg({ tone: 'error', text: errMsg(err) });
            }
          }}>Simular chamada recebida</Button>}
        </div>
      </form>
    </Card>
  );
}
