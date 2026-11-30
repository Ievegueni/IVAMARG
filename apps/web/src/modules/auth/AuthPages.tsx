import loginBg from '../../assets/login-bg.jpg';
import { LogoMark } from '../../components/Logo';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../app/auth';
import { Alert, Button, Field, Input } from '../../components/ui';
import { api } from '../../lib/api';

/** Ecrã de entrada: imagem da marca em ecrã inteiro, formulário num cartão à frente. */
function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-950 p-4">
      <img src={loginBg} alt="" aria-hidden className="absolute inset-0 h-full w-full object-cover object-[75%_50%]" />
      <div className="absolute inset-0 bg-slate-950/40" aria-hidden />
      <main className="relative w-full max-w-sm rounded-2xl bg-white/95 p-8 shadow-2xl ring-1 ring-white/20 backdrop-blur">
        <div className="mb-6 flex flex-col items-center text-center" role="img" aria-label="Ivamarg">
          <LogoMark className="w-24" diamond="#1f1f23" />
          <p className="mt-2 pl-[0.3em] text-lg font-medium tracking-[0.3em] text-slate-900">IVAMARG</p>
        </div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{title}</h1>
        <div className="mt-5">{children}</div>
        <p className="mt-8 text-center text-xs text-slate-400">© Ivamarg, Lda · Luanda</p>
      </main>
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
    <AuthShell title="Entrar na plataforma">
      <form onSubmit={submit} className="space-y-4">
        <Alert>{error}</Alert>
        <Field label="Nome de utilizador">
          <Input autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={username} onChange={(e) => setUsername(e.target.value)} />
        </Field>
        <Field label="Palavra-passe">
          <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <div className="flex justify-end">
          <Link to="/recuperar-palavra-passe" className="text-sm font-medium text-brand-600 hover:text-brand-700">Esqueceu a palavra-passe?</Link>
        </div>
        <Button type="submit" disabled={busy} className="h-11 w-full">{busy ? 'A entrar…' : 'Entrar'}</Button>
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
