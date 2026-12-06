export type Position = 'GK' | 'DEF' | 'MID' | 'FWD';
export type Player = {
  id: string;
  name: string;
  club: string;
  position: Position;
  positionMissing?: boolean;
  price: number;
  active: boolean;
  avatar: string;
  imageUrl?: string;
  goalApiId?: string;
  officialIslId?: string;
  apiFootballId?: string;
  aggregateStatistics?: Record<string, unknown>;
  source?: 'manual' | 'goal-api' | 'api-football' | 'indian-super-league';
  priceSource?: 'unset' | 'manual' | 'estimated';
  fantasyPriceSet?: boolean;
  needsReview?: boolean;
  reviewReasons?: string[];
  manualOverrideFields?: string[];
};
export type Rules = {
  startingBudget: number;
  squadSize: number;
  maxPlayersPerClub: number;
  positionLimits: Record<Position, number>;
  captainMultiplier: number;
  viceCaptainMultiplier: number;
  automaticSubstitutions: boolean;
  rulesVersion: number;
  startingXI: number;
  deadline: string;
};
export type FootballScoring = {
  appearancePoints: number;
  appearanceMinimumMinutes: number;
  sixtyMinuteBonus: number;
  sixtyMinuteThreshold: number;
  goalPointsByPosition: Record<Position, number>;
  assistPoints: number;
  cleanSheetPointsByPosition: Record<Position, number>;
  cleanSheetMinimumMinutes: number;
  yellowCardPoints: number;
  redCardPoints: number;
  ownGoalPoints: number;
  penaltyMissedPoints: number;
  goalkeeperSavesPerPoint: number;
  goalkeeperSavePoints: number;
  penaltySavePoints: number;
  goalsConcededPerDeduction: number;
  goalsConcededPoints: number;
  defensiveContributionThresholds: Pick<Record<Position, number>, 'DEF' | 'MID' | 'FWD'>;
  defensiveContributionPoints: number;
  bonusPointsByRank: { first: number; second: number; third: number };
  scoringVersion: number;
};
export type RedCardType = 'none' | 'straight' | 'second-yellow';
export type PlayerMatchStats = {
  playerId: string;
  fixtureId: string;
  matchdayId: string;
  positionAtMatch: Position;
  minutes: number;
  goals: number;
  assists: number;
  goalsConceded: number;
  saves: number;
  penaltiesSaved: number;
  penaltiesMissed: number;
  yellowCards: number;
  redCardType: RedCardType;
  ownGoals: number;
  clearances: number;
  blocks: number;
  interceptions: number;
  tackles: number;
  ballRecoveries: number;
  bonusPoints: number;
  source: 'manual' | 'goal-api';
  manualOverride: boolean;
};
export type MatchPointBreakdown = {
  appearance: number;
  goals: number;
  assists: number;
  cleanSheet: number;
  saves: number;
  penaltiesSaved: number;
  goalsConceded: number;
  defensiveContributions: number;
  yellowCards: number;
  redCard: number;
  ownGoals: number;
  penaltiesMissed: number;
  bonus: number;
  total: number;
  defensiveActions: number;
};
export type Squad = {
  playerIds: string[];
  startingXI: string[];
  benchPlayerIds: string[];
  captainId: string;
  viceCaptainId: string;
  matchdayId?: string;
  initialMatchdayId?: string;
  initialMatchdayNumber?: number;
  transferVersion?: number;
  username?: string;
  published?: boolean;
};

export type TransferPair = {
  outPlayerId: string;
  inPlayerId: string;
};

export type ManagerTransferState = {
  uid: string;
  username: string;
  currentMatchdayId: string;
  currentMatchdayNumber: number;
  openingFreeTransfers: number;
  remainingFreeTransfers: number;
  transfersMadeInCurrentGw: number;
  pointsDeductionInCurrentGw: number;
  initialMatchdayId: string;
  initialMatchdayNumber: number;
  lastGrantedMatchdayId: string;
  lastGrantedMatchdayNumber: number;
  isLegacyPreTransferManager?: boolean;
  initializedBy?: string;
};

export type GameweekTransferSummary = {
  uid: string;
  username: string;
  matchdayId: string;
  matchdayNumber: number;
  openingFreeTransfers: number;
  transfersMade: number;
  freeTransfersUsed: number;
  extraTransfers: number;
  pointsDeduction: number;
  remainingFreeTransfers: number;
  lastSubmissionId?: string;
};

export type TransferHistoryRecord = {
  id: string;
  uid: string;
  username: string;
  matchdayId: string;
  matchdayNumber: number;
  matchdayName: string;
  playerOutId: string;
  playerOutName: string;
  playerOutClub: string;
  playerOutPosition: Position;
  playerOutPrice: number;
  playerInId: string;
  playerInName: string;
  playerInClub: string;
  playerInPosition: Position;
  playerInPrice: number;
  confirmedAt: string;
  transferNumberInGameweek: number;
  batchId: string;
  usedFreeTransfer: boolean;
  isExtraTransfer: boolean;
  pointsDeduction: number;
  status: 'confirmed' | 'reversed_by_admin' | 'adjusted_by_admin';
  adminNote?: string;
};

export type FreeTransferGrant = {
  id: string;
  uid: string;
  username: string;
  matchdayId: string;
  matchdayNumber: number;
  previousRemainingFreeTransfers: number;
  grantedAmount: number;
  newAvailableFreeTransfers: number;
  grantedBy: string;
  grantType: 'gameweek_rollover' | 'season_initialization' | 'initial_squad_creation';
};

export type TransferAuditRecord = {
  id: string;
  action:
    | 'season-transfers-initialized'
    | 'gameweek-free-transfers-granted'
    | 'admin-transfer-correction'
    | 'admin-balance-adjusted'
    | 'admin-squad-corrected';
  actorUid: string;
  targetUid?: string;
  matchdayId?: string;
  reason: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  createdAt: string;
};
export const DEFAULT_RULES: Rules = {
  startingBudget: 100,
  squadSize: 15,
  maxPlayersPerClub: 3,
  positionLimits: { GK: 2, DEF: 5, MID: 5, FWD: 3 },
  captainMultiplier: 2,
  viceCaptainMultiplier: 2,
  automaticSubstitutions: true,
  rulesVersion: 2,
  startingXI: 11,
  deadline: '',
};
export const DEFAULT_FOOTBALL_SCORING: FootballScoring = {
  appearancePoints: 1,
  appearanceMinimumMinutes: 1,
  sixtyMinuteBonus: 1,
  sixtyMinuteThreshold: 60,
  goalPointsByPosition: { GK: 10, DEF: 6, MID: 5, FWD: 4 },
  assistPoints: 3,
  cleanSheetPointsByPosition: { GK: 4, DEF: 4, MID: 1, FWD: 0 },
  cleanSheetMinimumMinutes: 60,
  yellowCardPoints: -1,
  redCardPoints: -3,
  ownGoalPoints: -2,
  penaltyMissedPoints: -2,
  goalkeeperSavesPerPoint: 3,
  goalkeeperSavePoints: 1,
  penaltySavePoints: 5,
  goalsConcededPerDeduction: 2,
  goalsConcededPoints: -1,
  defensiveContributionThresholds: { DEF: 10, MID: 12, FWD: 12 },
  defensiveContributionPoints: 2,
  bonusPointsByRank: { first: 3, second: 2, third: 1 },
  scoringVersion: 2,
};
