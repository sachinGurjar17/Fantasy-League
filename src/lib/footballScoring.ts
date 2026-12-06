import {
  type FootballScoring,
  type MatchPointBreakdown,
  type PlayerMatchStats,
  type Player,
  type Position,
} from '../types';

export type ScoredPlayerMatch = {
  stats: PlayerMatchStats;
  breakdown: MatchPointBreakdown;
};

export type GameweekPlayerScore = {
  points: number;
  played: boolean;
  position: Position;
  fixtureBreakdowns: Record<string, MatchPointBreakdown>;
  breakdown: Omit<MatchPointBreakdown, 'defensiveActions'>;
};

export function canEditGameweekScores(status: string) {
  return status !== 'published';
}

export function calculatePlayerMatchPoints(
  stats: PlayerMatchStats,
  rules: FootballScoring,
): MatchPointBreakdown {
  const position = stats.positionAtMatch;
  const appeared = stats.minutes >= rules.appearanceMinimumMinutes;
  const appearance = appeared
    ? rules.appearancePoints +
      (stats.minutes >= rules.sixtyMinuteThreshold ? rules.sixtyMinuteBonus : 0)
    : 0;
  const goals = stats.goals * rules.goalPointsByPosition[position];
  const assists = stats.assists * rules.assistPoints;
  const cleanSheet =
    stats.minutes >= rules.cleanSheetMinimumMinutes && stats.goalsConceded === 0
      ? rules.cleanSheetPointsByPosition[position]
      : 0;
  const saves =
    position === 'GK'
      ? Math.floor(stats.saves / Math.max(1, rules.goalkeeperSavesPerPoint)) *
        rules.goalkeeperSavePoints
      : 0;
  const penaltiesSaved = position === 'GK' ? stats.penaltiesSaved * rules.penaltySavePoints : 0;
  const goalsConcededCount =
    position === 'GK' || position === 'DEF'
      ? Math.floor(stats.goalsConceded / Math.max(1, rules.goalsConcededPerDeduction))
      : 0;
  // Avoid persisting negative zero when fewer than the deduction threshold were conceded.
  const goalsConceded =
    goalsConcededCount === 0 ? 0 : goalsConcededCount * rules.goalsConcededPoints;
  const cbit = stats.clearances + stats.blocks + stats.interceptions + stats.tackles;
  const defensiveActions = cbit + (position === 'DEF' ? 0 : stats.ballRecoveries);
  const threshold =
    position === 'DEF'
      ? rules.defensiveContributionThresholds.DEF
      : position === 'MID' || position === 'FWD'
        ? rules.defensiveContributionThresholds[position]
        : Number.POSITIVE_INFINITY;
  const defensiveContributions =
    defensiveActions >= threshold ? rules.defensiveContributionPoints : 0;
  const yellowCards = stats.yellowCards * rules.yellowCardPoints;
  const redCard = stats.redCardType === 'none' ? 0 : rules.redCardPoints;
  const ownGoals = stats.ownGoals * rules.ownGoalPoints;
  const penaltiesMissed = stats.penaltiesMissed * rules.penaltyMissedPoints;
  const bonus = stats.bonusPoints;
  const total =
    appearance +
    goals +
    assists +
    cleanSheet +
    saves +
    penaltiesSaved +
    goalsConceded +
    defensiveContributions +
    yellowCards +
    redCard +
    ownGoals +
    penaltiesMissed +
    bonus;

  return {
    appearance,
    goals,
    assists,
    cleanSheet,
    saves,
    penaltiesSaved,
    goalsConceded,
    defensiveContributions,
    yellowCards,
    redCard,
    ownGoals,
    penaltiesMissed,
    bonus,
    total,
    defensiveActions,
  };
}

const emptyGameweekBreakdown = () => ({
  appearance: 0,
  goals: 0,
  assists: 0,
  cleanSheet: 0,
  saves: 0,
  penaltiesSaved: 0,
  goalsConceded: 0,
  defensiveContributions: 0,
  yellowCards: 0,
  redCard: 0,
  ownGoals: 0,
  penaltiesMissed: 0,
  bonus: 0,
  total: 0,
});

/** Deterministically replaces a player's per-match score when recalculated. */
export function calculateGameweekPlayerScores(
  fixtures: Array<{ id: string; stats: PlayerMatchStats[] }>,
  players: Player[],
  rules: FootballScoring,
): Record<string, GameweekPlayerScore> {
  const scores: Record<string, GameweekPlayerScore> = {};
  for (const player of players) {
    scores[player.id] = {
      points: 0,
      played: false,
      position: player.position,
      fixtureBreakdowns: {},
      breakdown: emptyGameweekBreakdown(),
    };
  }

  for (const fixture of fixtures) {
    for (const stats of fixture.stats) {
      const current = scores[stats.playerId] ?? {
        points: 0,
        played: false,
        position: stats.positionAtMatch,
        fixtureBreakdowns: {},
        breakdown: emptyGameweekBreakdown(),
      };
      const breakdown = calculatePlayerMatchPoints(stats, rules);
      const aggregate = { ...current.breakdown };
      for (const key of Object.keys(aggregate) as Array<keyof typeof aggregate>)
        aggregate[key] += breakdown[key];
      scores[stats.playerId] = {
        points: current.points + breakdown.total,
        played: current.played || stats.minutes >= rules.appearanceMinimumMinutes,
        position: stats.positionAtMatch,
        fixtureBreakdowns: { ...current.fixtureBreakdowns, [fixture.id]: breakdown },
        breakdown: aggregate,
      };
    }
  }
  return scores;
}
