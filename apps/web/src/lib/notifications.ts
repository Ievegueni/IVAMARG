import { useSyncExternalStore } from 'react';
import { api } from './api';

export type N = { id: string; title: string; body: string | null; link: string | null; readAt: string | null; createdAt: string };
type Data = { items: N[]; unread: number; pending: { id: string; link: string }[]; loaded?: boolean };

// Estado único para o sino, o menu e os separadores (um só polling, mesmo com vários sinos montados).
let data: Data = { items: [], unread: 0, pending: [] };
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

export const loadNotifications = () =>
  api<Data>('/notifications').then((d) => { data = { ...d, loaded: true }; subs.forEach((f) => f()); }).catch(() => {});

function subscribe(f: () => void) {
  subs.add(f);
  if (!timer) {
    loadNotifications();
    // ponytail: polling a cada minuto; trocar por SSE/websocket se for preciso tempo real.
    timer = setInterval(loadNotifications, 60_000);
  }
  return () => {
    subs.delete(f);
    if (!subs.size) { clearInterval(timer); timer = undefined; }
  };
}

export const useNotifications = () => useSyncExternalStore(subscribe, () => data);

export const markRead = (ids: string[]) =>
  ids.length ? api('/notifications/read', { method: 'POST', body: { ids } }).then(loadNotifications) : Promise.resolve();

/** Caminho e separador (`?tab=`) do link de uma notificação. */
export const splitLink = (link: string) => {
  const u = new URL(link, 'http://x');
  return { path: u.pathname, tab: u.searchParams.get('tab') };
};

/** Contador por separador de uma página (ex.: /financeiro?tab=expenses). */
export function useTabCounts(path: string) {
  const { pending } = useNotifications();
  const counts: Record<string, number> = {};
  for (const n of pending) {
    const l = splitLink(n.link);
    if (l.path === path && l.tab) counts[l.tab] = (counts[l.tab] ?? 0) + 1;
  }
  return counts;
}
