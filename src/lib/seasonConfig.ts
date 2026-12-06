import {
  DEFAULT_FOOTBALL_SCORING,
  DEFAULT_RULES,
  type FootballScoring,
  type Rules,
} from '../types';

export function normalizeSeasonRules(value: Record<string, unknown> = {}): Rules {
  return {
    ...DEFAULT_RULES,
    ...value,
    // The current season follows the requested FPL captain fallback and autosub rules.
    captainMultiplier: DEFAULT_RULES.captainMultiplier,
    viceCaptainMultiplier: DEFAULT_RULES.viceCaptainMultiplier,
    automaticSubstitutions: true,
    rulesVersion: DEFAULT_RULES.rulesVersion,
    positionLimits:
      value.positionLimits && typeof value.positionLimits === 'object'
        ? { ...DEFAULT_RULES.positionLimits, ...value.positionLimits }
        : DEFAULT_RULES.positionLimits,
  } as Rules;
}

export function normalizeFootballScoring(value: Record<string, unknown> = {}): FootballScoring {
  const savedGoals = value.goalPointsByPosition;
  const savedCleanSheets = value.cleanSheetPointsByPosition;
  const savedDefensiveThresholds = value.defensiveContributionThresholds;
  const savedBonusPoints = value.bonusPointsByRank;
  return {
    ...DEFAULT_FOOTBALL_SCORING,
    ...value,
    goalPointsByPosition: {
      ...DEFAULT_FOOTBALL_SCORING.goalPointsByPosition,
      ...(savedGoals && typeof savedGoals === 'object' ? savedGoals : {}),
    },
    cleanSheetPointsByPosition: {
      ...DEFAULT_FOOTBALL_SCORING.cleanSheetPointsByPosition,
      ...(savedCleanSheets && typeof savedCleanSheets === 'object' ? savedCleanSheets : {}),
    },
    defensiveContributionThresholds: {
      ...DEFAULT_FOOTBALL_SCORING.defensiveContributionThresholds,
      ...(savedDefensiveThresholds && typeof savedDefensiveThresholds === 'object'
        ? savedDefensiveThresholds
        : {}),
    },
    bonusPointsByRank: {
      ...DEFAULT_FOOTBALL_SCORING.bonusPointsByRank,
      ...(savedBonusPoints && typeof savedBonusPoints === 'object' ? savedBonusPoints : {}),
    },
    scoringVersion: DEFAULT_FOOTBALL_SCORING.scoringVersion,
  } as FootballScoring;
}

export function legacyPublishedRules(current: Rules): Rules {
  return {
    ...current,
    viceCaptainMultiplier: 1.5,
    automaticSubstitutions: false,
    rulesVersion: 1,
  };
}

export function snapshotRules(value: unknown, fallback: Rules): Rules {
  if (!value || typeof value !== 'object') return legacyPublishedRules(fallback);
  const snapshot = value as Record<string, unknown>;
  if (Number(snapshot.rulesVersion) !== 2) return legacyPublishedRules(fallback);
  return normalizeSeasonRules(snapshot);
}
