import loginBg from '../../assets/login-bg.jpg';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../app/auth';
import { Alert, Button, Field, Input } from '../../components/ui';
import { api } from '../../lib/api';

/**
 * Ecrã de entrada: imagem da marca (recortada à volta do logótipo, 2,4:1) à largura do ecrã, no topo, a fundir-se
 * no fundo escuro (#0e0e0e = cor da base da imagem). O logótipo acaba a ~22vw do topo; o formulário fica a meio
 * da página, nunca acima de 24vw para não tapar o logótipo.
 */
function AuthShell({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className="relative flex min-h-screen flex-col items-center overflow-hidden bg-[#0e0e0e] px-4 pt-[max(30vw,calc(50vh-6rem))] pb-8 lg:pt-[max(24vw,calc(50vh-6rem))]">
      <div className="absolute inset-x-0 top-0" aria-hidden>
        <img src={loginBg} alt="" className="block w-full" />
        <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-b from-transparent to-[#0e0e0e]" />
      </div>
      <main className={`relative w-full max-w-sm rounded-2xl bg-white/95 p-6 shadow-2xl ring-1 ring-white/20 backdrop-blur sm:p-8 lg:p-6 ${wide ? 'lg:max-w-3xl' : 'lg:max-w-md'}`}>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 lg:text-lg">{title}</h1>
        <div className="mt-5 lg:mt-3">{children}</div>
      </main>
      <p className="relative mt-4 text-xs text-white/60">© Ivamarg, Lda · Luanda</p>
    </div>
  );
}

export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={from} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(username, password);
      navigate(from, { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Entrar na plataforma" wide>
      <form onSubmit={submit} className="space-y-4 lg:space-y-2">
        <Alert>{error}</Alert>
        <div className="space-y-4 lg:grid lg:grid-cols-[1fr_1fr_auto] lg:items-end lg:gap-3 lg:space-y-0">
          <Field label="Nome de utilizador">
            <Input autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={username} onChange={(e) => setUsername(e.target.value)} />
          </Field>
          <Field label="Palavra-passe">
            <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Button type="submit" disabled={busy} className="h-11 w-full lg:w-36">{busy ? 'A entrar…' : 'Entrar'}</Button>
        </div>
        <div className="flex justify-end">
          <Link to="/recuperar-palavra-passe" className="text-sm font-medium text-brand-600 hover:text-brand-700">Esqueceu a palavra-passe?</Link>
        </div>
      </form>
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/auth/forgot-password', { method: 'POST', body: { email } });
      setSent(true);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <AuthShell title="Recuperar palavra-passe">
      {sent ? (
        <Alert tone="success">Se o email estiver registado, vai receber um link para definir uma nova palavra-passe.</Alert>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Alert>{error}</Alert>
          <Field label="Email">
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Button type="submit" className="w-full">Enviar link</Button>
        </form>
      )}
      <Link to="/entrar" className="mt-4 block text-center text-sm text-brand-600 hover:underline">Voltar ao início de sessão</Link>
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const token = useSearchParams()[0].get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError('As palavras-passe não coincidem.');
    try {
      await api('/auth/reset-password', { method: 'POST', body: { token, password } });
      setDone(true);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <AuthShell title="Definir nova palavra-passe">
      {done ? (
        <Alert tone="success">Palavra-passe alterada. Já pode entrar.</Alert>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Alert>{error}</Alert>
          <Field label="Nova palavra-passe (mín. 8 caracteres)">
            <Input type="password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label="Confirmar palavra-passe">
            <Input type="password" minLength={8} required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </Field>
          <Button type="submit" className="w-full">Guardar</Button>
        </form>
      )}
      <Link to="/entrar" className="mt-4 block text-center text-sm text-brand-600 hover:underline">Ir para o início de sessão</Link>
    </AuthShell>
  );
}
