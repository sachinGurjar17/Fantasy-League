import type { Player } from '../types';

function normalizeIdentityPart(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function samePlayerIdentity(first: Player, second: Player): boolean {
  if (first.goalApiId && second.goalApiId && first.goalApiId.trim() === second.goalApiId.trim())
    return true;
  if (
    first.apiFootballId &&
    second.apiFootballId &&
    first.apiFootballId.trim() === second.apiFootballId.trim()
  )
    return true;

  const firstName = normalizeIdentityPart(first.name);
  const secondName = normalizeIdentityPart(second.name);
  const firstClub = normalizeIdentityPart(first.club);
  const secondClub = normalizeIdentityPart(second.club);
  return Boolean(firstName && firstClub && firstName === secondName && firstClub === secondClub);
}

export function uniquePlayers(players: Player[]): Player[] {
  const unique: Player[] = [];
  for (const player of players) {
    const duplicateIndex = unique.findIndex((existing) => samePlayerIdentity(existing, player));
    if (duplicateIndex < 0) {
      unique.push(player);
      continue;
    }

    const existing = unique[duplicateIndex];
    const preferred = player.active && !existing.active ? player : existing;
    const secondary = preferred === existing ? player : existing;
    unique[duplicateIndex] = {
      ...preferred,
      imageUrl: preferred.imageUrl ?? secondary.imageUrl,
      goalApiId: preferred.goalApiId ?? secondary.goalApiId,
      apiFootballId: preferred.apiFootballId ?? secondary.apiFootballId,
    };
  }
  return unique;
}
