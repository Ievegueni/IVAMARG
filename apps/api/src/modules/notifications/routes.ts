import type { FastifyInstance } from 'fastify';
import { prisma } from '../../lib/prisma';

export async function notificationRoutes(app: FastifyInstance) {
  const auth = { preHandler: app.guard() };

  app.get('/', auth, async (req) => {
    const userId = req.currentUser!.id;
    const [items, unread, pending] = await Promise.all([
      prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 20 }),
      prisma.notification.count({ where: { userId, readAt: null } }),
      // Por ler com link: contadores no menu e nos separadores.
      prisma.notification.findMany({ where: { userId, readAt: null, link: { not: null } }, select: { id: true, link: true }, orderBy: { createdAt: 'desc' }, take: 500 }),
    ]);
    return { items, unread, pending };
  });

  app.post<{ Body: { ids?: string[] } }>('/read', auth, async (req) => {
    const ids = (req.body?.ids ?? []).filter((x) => typeof x === 'string').slice(0, 500);
    await prisma.notification.updateMany({ where: { id: { in: ids }, userId: req.currentUser!.id, readAt: null }, data: { readAt: new Date() } });
    return { ok: true };
  });

  app.post('/read-all', auth, async (req) => {
    await prisma.notification.updateMany({ where: { userId: req.currentUser!.id, readAt: null }, data: { readAt: new Date() } });
    return { ok: true };
  });
}
