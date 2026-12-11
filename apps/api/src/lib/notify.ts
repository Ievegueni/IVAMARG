import { sendEmail } from '../jobs/outbound';
import { env } from './env';
import { prisma } from './prisma';

/**
 * Notificação in-app + email. Chamar depois do commit da transacção.
 * `replaces`: alerta que se repete sobre a mesma coisa (stock mínimo, documento, salários…). As anteriores por ler
 * com o mesmo link e cujo título contém este texto passam a lidas, para o sino contar cada assunto uma só vez.
 */
export async function notify(userIds: string[], { replaces, ...n }: { title: string; body?: string; link?: string; replaces?: string }) {
  if (!userIds.length) return;
  if (replaces)
    await prisma.notification.updateMany({ where: { userId: { in: userIds }, readAt: null, link: n.link ?? null, title: { contains: replaces } }, data: { readAt: new Date() } });
  await prisma.notification.createMany({ data: userIds.map((userId) => ({ userId, ...n })) });
  const users = await prisma.user.findMany({ where: { id: { in: userIds }, active: true, notifyEmail: true }, select: { email: true } });
  const link = n.link ? `<p><a href="${env.APP_URL}${n.link}">Abrir na plataforma</a></p>` : '';
  await Promise.all(users.map((u) => sendEmail(u.email, n.title, `<p>${n.body ?? n.title}</p>${link}`)));
}

/** Utilizadores activos com uma permissão (administradores incluídos). */
export const usersWithPermission = async (permission: string) =>
  (
    await prisma.user.findMany({
      where: { active: true, role: { OR: [{ isAdmin: true }, { permissions: { has: permission } }] } },
      select: { id: true },
    })
  ).map((u) => u.id);
