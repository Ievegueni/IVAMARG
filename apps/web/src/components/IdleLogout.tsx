import { useEffect, useState } from 'react';
import { useAuth } from '../app/auth';
import { useAppSettings } from '../lib/options';

const KEY = 'ivamarg_last_active';
const read = () => { try { return Number(localStorage.getItem(KEY)) || Date.now(); } catch { return Date.now(); } };
const touch = () => { try { localStorage.setItem(KEY, String(Date.now())); } catch { /* sem storage: conta só este separador */ } };

/** Logout automático após X minutos sem uso (backoffice auth.idleMinutes; 0 = desligado). Actividade em qualquer separador conta. */
export function IdleLogout() {
  const { logout } = useAuth();
  const minutes = useAppSettings().data?.idleMinutes ?? 0;
  const [left, setLeft] = useState<number | null>(null);

  useEffect(() => {
    if (!minutes) return;
    let last = Date.now();
    touch();
    const active = () => { if (Date.now() - last > 5000) { last = Date.now(); touch(); } };
    const evs = ['pointerdown', 'keydown', 'scroll', 'touchstart'] as const;
    evs.forEach((e) => window.addEventListener(e, active, { passive: true }));
    const timer = setInterval(() => {
      const remaining = Math.max(read(), last) + minutes * 60_000 - Date.now();
      if (remaining <= 0) logout();
      setLeft(remaining <= 60_000 ? Math.ceil(remaining / 1000) : null);
    }, 1000);
    return () => { clearInterval(timer); evs.forEach((e) => window.removeEventListener(e, active)); };
  }, [minutes, logout]);

  if (left === null) return null;
  return (
    <div role="alert" className="fixed inset-x-0 bottom-4 z-50 mx-auto w-fit max-w-[calc(100%-2rem)] rounded-lg bg-amber-100 px-4 py-3 text-sm text-amber-900 shadow-lg">
      Sem actividade: a sessão termina em {left} s. <button className="ml-2 cursor-pointer font-semibold underline" onClick={() => { touch(); setLeft(null); }}>Continuar</button>
    </div>
  );
}
