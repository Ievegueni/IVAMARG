import type { Prisma } from '@prisma/client';
import { audit, type Ctx } from '../../lib/audit';
import { AppError } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { getSetting } from '../../lib/settings';

/** Listas modelo dos serviços (guardadas em Setting). Obras e furos: fases/etapas iniciais; limpeza e jardinagem: checklist de cada visita. */
export const CHECKLISTS = {
  obras: { key: 'projects.phases', label: 'Fases iniciais das obras', description: 'Fases criadas numa obra nova quando a proposta não traz fases.' },
  furos: { key: 'boreholes.stages', label: 'Etapas de execução dos furos', description: 'Etapas criadas em cada furo novo.' },
  limpeza: { key: 'cleaning.checklist', label: 'Checklist de visitas de limpeza', description: 'Itens a confirmar em cada visita.' },
  jardinagem: { key: 'gardening.checklist', label: 'Checklist de visitas de jardinagem', description: 'Itens a confirmar em cada visita.' },
} as const;
export type ChecklistKind = keyof typeof CHECKLISTS;
export const CHECKLIST_KINDS = Object.keys(CHECKLISTS) as [ChecklistKind, ...ChecklistKind[]];

/** Visitas planeadas (futuras) de limpeza ou jardinagem. Limpeza = linha que não é de jardinagem, ou contrato sem linha. */
async function plannedVisitsWhere(kind: 'limpeza' | 'jardinagem'): Promise<Prisma.ServiceVisitWhereInput> {
  // Contract não tem relação businessLine no Prisma: filtrar pelos ids das linhas de jardinagem.
  const garden = (await prisma.businessLine.findMany({ where: { kind: 'GARDENING' }, select: { id: true } })).map((l) => l.id);
  return {
    status: 'PLANNED',
    scheduledAt: { gt: new Date() },
    contract: kind === 'jardinagem' ? { businessLineId: { in: garden } } : { OR: [{ businessLineId: null }, { businessLineId: { notIn: garden } }] },
  };
}

export async function getChecklists() {
  const out = {} as Record<ChecklistKind, { items: string[]; plannedVisits?: number }>;
  for (const kind of CHECKLIST_KINDS) {
    const items = await getSetting<string[]>(CHECKLISTS[kind].key, []);
    out[kind] = { items, ...((kind === 'limpeza' || kind === 'jardinagem') && { plannedVisits: await prisma.serviceVisit.count({ where: await plannedVisitsWhere(kind) }) }) };
  }
  return out;
}

/** Grava a lista; em limpeza/jardinagem pode também actualizar as visitas planeadas (mantém o que já estava marcado). */
export async function saveChecklist(ctx: Ctx, kind: ChecklistKind, items: string[], applyToPlanned = false) {
  const clean = [...new Set(items.map((x) => x.trim()).filter(Boolean))];
  if (!clean.length) throw new AppError(400, 'EMPTY_CHECKLIST', 'A lista precisa de pelo menos um item');
  const def = CHECKLISTS[kind];
  const before = await getSetting<string[]>(def.key, []);
  return prisma.$transaction(async (tx) => {
    await tx.setting.upsert({ where: { key: def.key }, update: { value: clean }, create: { key: def.key, value: clean, label: def.label, description: def.description } });
    let updatedVisits = 0;
    if (applyToPlanned && (kind === 'limpeza' || kind === 'jardinagem')) {
      const visits = await tx.serviceVisit.findMany({ where: await plannedVisitsWhere(kind), select: { id: true, checklist: true } });
      for (const v of visits) {
        const done = new Set(((v.checklist as { item: string; done: boolean }[]) ?? []).filter((c) => c.done).map((c) => c.item));
        await tx.serviceVisit.update({ where: { id: v.id }, data: { checklist: clean.map((item) => ({ item, done: done.has(item) })) } });
      }
      updatedVisits = visits.length;
    }
    await audit(ctx, { entity: 'Setting', entityId: def.key, action: 'update', before, after: { items: clean, updatedVisits } }, tx);
    return { items: clean, updatedVisits };
  });
}
