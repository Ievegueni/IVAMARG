import { hasPermission, type ModuleKey, type Permission } from '@ivamarg/shared';
import type { PublicUser } from '../modules/users/service';
import { forbidden } from './errors';

/** Sem `<módulo>.viewAll` o utilizador só vê a sua carteira (registos de que é responsável). */
export const seesAll = (user: PublicUser, module: ModuleKey) => hasPermission(user, `${module}.viewAll` as Permission);

/** Filtro Prisma por responsável, ou {} se vê tudo. */
export const ownerFilter = (user: PublicUser, module: ModuleKey) => (seesAll(user, module) ? {} : { ownerId: user.id });

export function assertOwner(user: PublicUser, module: ModuleKey, ownerId: string | null | undefined) {
  if (!seesAll(user, module) && ownerId !== user.id) throw forbidden();
}

/** Linhas do pipeline a que o utilizador está limitado, ou null se não tiver limite (administrador ou nenhuma marcada). */
export const pipelineLines = (user: PublicUser) => (user.isAdmin || !user.pipelineLineIds?.length ? null : user.pipelineLineIds);

/**
 * Acesso a uma oportunidade. Limitado por linhas: vê todas as dessas linhas.
 * Sem limite: regra antiga da carteira (só as suas, a menos que tenha pipeline.viewAll).
 */
export function assertPipelineAccess(user: PublicUser, opp: { businessLineId: string; ownerId: string | null }) {
  const lines = pipelineLines(user);
  if (lines) {
    if (!lines.includes(opp.businessLineId)) throw forbidden();
  } else assertOwner(user, 'pipeline', opp.ownerId);
}
