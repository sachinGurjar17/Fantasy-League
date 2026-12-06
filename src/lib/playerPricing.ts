import {
  DEFAULT_FOOTBALL_SCORING,
  type FootballScoring,
  type Player,
  type Position,
} from '../types';
import { normalizeFootballScoring } from './seasonConfig';

const statKeys = ['goals', 'assists', 'yellowCards', 'redCards'] as const;
const positionBasePrice: Record<Position, number> = { GK: 4, DEF: 4.5, MID: 5, FWD: 5 };

type PriceConfidence = 'complete' | 'partial' | 'baseline';

export type PlayerPriceEstimate = {
  price: number;
  pointsPerAppearance?: number;
  appearances?: number;
  confidence: PriceConfidence;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function numeric(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value)))
    return Number(value);
  return undefined;
}

export function scoringFromConfig(value: unknown): FootballScoring {
  return normalizeFootballScoring(record(value));
}

export function estimatePlayerPrice(
  player: Player,
  scoring: FootballScoring = DEFAULT_FOOTBALL_SCORING,
): PlayerPriceEstimate {
  const basePrice = positionBasePrice[player.position];
  const stats = player.aggregateStatistics ?? {};
  const appearances = numeric(stats.matchPlayed);
  const availableStats = statKeys.filter((key) => numeric(stats[key]) !== undefined);

  if (!appearances || appearances <= 0 || availableStats.length === 0) {
    return { price: basePrice, appearances, confidence: 'baseline' };
  }

  let points = scoring.appearancePoints * appearances;
  const goals = numeric(stats.goals);
  const assists = numeric(stats.assists);
  const yellowCards = numeric(stats.yellowCards);
  const redCards = numeric(stats.redCards);
  if (goals !== undefined) points += goals * scoring.goalPointsByPosition[player.position];
  if (assists !== undefined) points += assists * scoring.assistPoints;
  if (yellowCards !== undefined) points += yellowCards * scoring.yellowCardPoints;
  if (redCards !== undefined) points += redCards * scoring.redCardPoints;

  const pointsPerAppearance = points / appearances;
  const rawPrice = basePrice + Math.max(0, pointsPerAppearance - 2) * 0.5;
  const price = Math.min(15, Math.max(basePrice, Math.round(rawPrice * 2) / 2));

  return {
    price,
    pointsPerAppearance,
    appearances,
    confidence: availableStats.length === statKeys.length ? 'complete' : 'partial',
  };
}

export function canApplyEstimatedPrice(player: Player): boolean {
  const manuallyPriced =
    player.priceSource === 'manual' || player.manualOverrideFields?.includes('price') === true;
  if (manuallyPriced) return false;
  return (
    player.fantasyPriceSet === false ||
    player.priceSource === 'estimated' ||
    player.priceSource === 'unset' ||
    player.price <= 0
  );
}

export function estimatedPricePatch(player: Player, estimate: PlayerPriceEstimate) {
  const reviewReasons = (player.reviewReasons ?? []).filter((reason) => reason !== 'fantasy_price');
  const unresolvedReview =
    reviewReasons.length > 0 ||
    (player.needsReview === true && (player.reviewReasons?.length ?? 0) === 0);
  return {
    price: estimate.price,
    priceSource: 'estimated' as const,
    fantasyPriceSet: true,
    needsReview: unresolvedReview,
    reviewReasons,
  };
}
