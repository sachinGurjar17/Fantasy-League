import type { Player, Position, Rules, Squad } from '../types';
import { samePlayerIdentity } from './playerIdentity';
export function validateSquad(s: Squad, p: Player[], r: Rules): string[] {
  const byId = new Map(p.map((x) => [x.id, x]));
  const errors: string[] = [];
  if (new Set(s.playerIds).size !== s.playerIds.length)
    errors.push('A player can only be selected once.');
  const selectedPlayers = s.playerIds
    .map((id) => byId.get(id))
    .filter((player): player is Player => player !== undefined);
  const containsDuplicatePlayer = selectedPlayers.some((player, index) =>
    selectedPlayers
      .slice(index + 1)
      .some((other) => player && other && samePlayerIdentity(player, other)),
  );
  if (containsDuplicatePlayer && !errors.includes('A player can only be selected once.'))
    errors.push('A player can only be selected once.');
  if (s.playerIds.length !== r.squadSize) errors.push(`Select exactly ${r.squadSize} players.`);
  for (const [pos, count] of Object.entries(r.positionLimits)) {
    const actual = s.playerIds.filter((id) => byId.get(id)?.position === pos).length;
    if (actual !== count)
      errors.push(`Select exactly ${count} ${pos} players (currently ${actual}).`);
  }
  const clubCounts = new Map<string, { club: string; count: number }>();
  s.playerIds.forEach((id) => {
    const club = byId.get(id)?.club.trim();
    if (!club) return;
    const key = club.toLowerCase();
    const current = clubCounts.get(key);
    clubCounts.set(key, { club, count: (current?.count ?? 0) + 1 });
  });
  for (const { club, count } of clubCounts.values()) {
    if (count > r.maxPlayersPerClub)
      errors.push(`Select no more than ${r.maxPlayersPerClub} players from ${club}.`);
  }
  const cost = s.playerIds.reduce((n, id) => n + (byId.get(id)?.price ?? 0), 0);
  if (cost > r.startingBudget)
    errors.push(`Budget exceeded by ${(cost - r.startingBudget).toFixed(1)} credits.`);
  if (s.startingXI.length !== r.startingXI) errors.push(`Choose ${r.startingXI} starters.`);
  if (
    new Set([...s.startingXI, ...s.benchPlayerIds]).size !== r.squadSize ||
    s.startingXI.some((id) => !s.playerIds.includes(id)) ||
    s.benchPlayerIds.some((id) => !s.playerIds.includes(id))
  )
    errors.push('Starting XI and bench must contain every squad player exactly once.');
  const counts = { GK: 0, DEF: 0, MID: 0, FWD: 0 };
  s.startingXI.forEach((id) => {
    const pos = byId.get(id)?.position;
    if (pos) counts[pos]++;
  });
  if (
    counts.GK !== 1 ||
    counts.DEF < 3 ||
    counts.DEF > 5 ||
    counts.MID < 2 ||
    counts.MID > 5 ||
    counts.FWD < 1 ||
    counts.FWD > 3
  )
    errors.push(
      'Starting formation must be 1 goalkeeper, 3–5 defenders, 2–5 midfielders and 1–3 forwards.',
    );
  if (!s.startingXI.includes(s.captainId) || !s.startingXI.includes(s.viceCaptainId))
    errors.push('Captain and vice-captain must be in the starting XI.');
  if (s.captainId === s.viceCaptainId)
    errors.push('Captain and vice-captain must be different players.');
  return errors;
}
export function scoreSquad(
  s: Squad,
  points: Record<string, number>,
  didPlay: Record<string, boolean>,
  captainMultiplier: number,
  viceMultiplier: number,
  positions?: Record<string, Position>,
  automaticSubstitutions = true,
) {
  const effectiveXI = new Set(s.startingXI.filter((id) => didPlay[id] !== false));
  if (automaticSubstitutions && positions) {
    const ineligible = s.startingXI.filter((id) => didPlay[id] === false);
    const benchPlayed = s.benchPlayerIds.filter((id) => didPlay[id] !== false);
    const formationIsValid = (ids: Set<string>) => {
      const counts: Record<Position, number> = { GK: 0, DEF: 0, MID: 0, FWD: 0 };
      ids.forEach((id) => {
        const position = positions[id];
        if (position) counts[position]++;
      });
      return (
        counts.GK === 1 &&
        counts.DEF >= 3 && counts.DEF <= 5 &&
        counts.MID >= 2 && counts.MID <= 5 &&
        counts.FWD >= 1 && counts.FWD <= 3
      );
    };

    // The reserve goalkeeper only replaces the starting goalkeeper. Outfield
    // substitutes follow the saved bench order and must preserve formation.
    const absentGoalkeeper = ineligible.find((id) => positions[id] === 'GK');
    const reserveGoalkeeper = benchPlayed.find((id) => positions[id] === 'GK');
    if (absentGoalkeeper && reserveGoalkeeper) {
      const candidate = new Set(effectiveXI);
      candidate.add(reserveGoalkeeper);
      if (formationIsValid(candidate)) effectiveXI.add(reserveGoalkeeper);
    }

    const absentOutfield = ineligible.filter((id) => positions[id] !== 'GK');
    for (const substitute of benchPlayed.filter((id) => positions[id] !== 'GK')) {
      const replaceable = absentOutfield.find(() => {
        const candidate = new Set(effectiveXI);
        candidate.add(substitute);
        return formationIsValid(candidate);
      });
      if (!replaceable) continue;
      effectiveXI.add(substitute);
      absentOutfield.splice(absentOutfield.indexOf(replaceable), 1);
    }
  }

  let basePoints = 0,
    captainBonus = 0,
    viceCaptainBonus = 0;
  for (const id of effectiveXI) basePoints += points[id] ?? 0;
  const captainPlayed = didPlay[s.captainId] !== false;
  const viceCaptainPlayed = didPlay[s.viceCaptainId] !== false;
  if (captainPlayed && effectiveXI.has(s.captainId))
    captainBonus = (points[s.captainId] ?? 0) * (captainMultiplier - 1);
  else if (!captainPlayed && viceCaptainPlayed && effectiveXI.has(s.viceCaptainId))
    viceCaptainBonus = (points[s.viceCaptainId] ?? 0) * (viceMultiplier - 1);
  return {
    basePoints,
    captainBonus,
    viceCaptainBonus,
    totalPoints: basePoints + captainBonus + viceCaptainBonus,
  };
}
