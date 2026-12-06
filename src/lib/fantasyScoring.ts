import type { Position, Rules, Squad } from '../types';
import { scoreSquad } from './validation';

export type BaseScore = { points: number; played: boolean; position?: Position };

export type SeasonCalculationOptions = {
  /** Per-matchday confirmed squad snapshots: matchdayId -> uid -> Squad */
  squadsByMatchday?: Record<string, Record<string, Squad>>;
  /** Per-matchday transfer points deductions: matchdayId -> uid -> pointsDeduction (>= 0) */
  deductionsByMatchday?: Record<string, Record<string, number>>;
  /** Numeric ordering for each matchdayId, used for carryover snapshot resolution */
  matchdayNumbers?: Record<string, number>;
  /** Initial active matchday number per manager (prevents scoring prior to join) */
  initialMatchdayNumberByUid?: Record<string, number>;
};

export type SeasonRow = {
  uid: string;
  username: string;
  squadSize: number;
  points: number;
  grossPoints: number;
  transferDeduction: number;
  matchdays: Record<string, number>;
  grossMatchdays: Record<string, number>;
  deductionsByMatchday: Record<string, number>;
};

function resolveMatchdaySquad(
  uid: string,
  fallbackSquad: Squad,
  matchdayId: string,
  options?: SeasonCalculationOptions,
): Squad | null {
  const squadsByMatchday = options?.squadsByMatchday;
  if (!squadsByMatchday) return fallbackSquad;

  const direct = squadsByMatchday[matchdayId]?.[uid];
  if (direct) return direct;

  const matchdayNumbers = options.matchdayNumbers;
  const targetNumber = matchdayNumbers?.[matchdayId];
  const initialNumber = options.initialMatchdayNumberByUid?.[uid];
  if (
    targetNumber !== undefined &&
    initialNumber !== undefined &&
    targetNumber < initialNumber
  ) {
    return null;
  }

  if (targetNumber !== undefined && matchdayNumbers) {
    let latestNumber = -Infinity;
    let latestSquad: Squad | undefined;
    for (const [snapshotMdId, byUid] of Object.entries(squadsByMatchday)) {
      const candidate = byUid[uid];
      const candidateNumber = matchdayNumbers[snapshotMdId];
      if (!candidate || candidateNumber === undefined) continue;
      if (candidateNumber <= targetNumber && candidateNumber > latestNumber) {
        latestNumber = candidateNumber;
        latestSquad = candidate;
      }
    }
    if (latestSquad) return latestSquad;
  }

  return fallbackSquad;
}

/** Client-derived totals. These are display values, never written back as authoritative data. */
export function calculateSeasonRows(
  squads: Array<{ uid: string; squad: Squad; username: string }>,
  scoresByMatchday: Record<string, Record<string, BaseScore>>,
  rules: Rules,
  rulesByMatchday: Record<string, Rules> = {},
  options?: SeasonCalculationOptions,
): SeasonRow[] {
  return squads
    .map(({ uid, squad, username }) => {
      const matchdays: Record<string, number> = {};
      const grossMatchdays: Record<string, number> = {};
      const deductionsByMatchday: Record<string, number> = {};
      let points = 0;
      let grossPoints = 0;
      let transferDeduction = 0;

      for (const [matchdayId, scores] of Object.entries(scoresByMatchday)) {
        const effectiveSquad = resolveMatchdaySquad(uid, squad, matchdayId, options);
        if (!effectiveSquad) continue;

        const base: Record<string, number> = {},
          played: Record<string, boolean> = {};
        const positions: Record<string, Position> = {};
        for (const [playerId, score] of Object.entries(scores)) {
          base[playerId] = score.points;
          played[playerId] = score.played;
          if (score.position) positions[playerId] = score.position;
        }
        const matchdayRules = rulesByMatchday[matchdayId] ?? rules;
        const canUsePositionSnapshot = effectiveSquad.playerIds.every(
          (playerId) => positions[playerId],
        );
        const gross = scoreSquad(
          effectiveSquad,
          base,
          played,
          matchdayRules.captainMultiplier,
          matchdayRules.viceCaptainMultiplier,
          canUsePositionSnapshot ? positions : undefined,
          matchdayRules.automaticSubstitutions,
        ).totalPoints;
        const deduction = Math.max(0, options?.deductionsByMatchday?.[matchdayId]?.[uid] ?? 0);
        const net = gross - deduction;

        grossMatchdays[matchdayId] = gross;
        deductionsByMatchday[matchdayId] = deduction;
        matchdays[matchdayId] = net;
        grossPoints += gross;
        transferDeduction += deduction;
        points += net;
      }
      return {
        uid,
        username,
        squadSize: squad.playerIds.length,
        points,
        grossPoints,
        transferDeduction,
        matchdays,
        grossMatchdays,
        deductionsByMatchday,
      };
    })
    .sort((a, b) => b.points - a.points || a.username.localeCompare(b.username));
}
