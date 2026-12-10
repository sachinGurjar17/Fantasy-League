import type {
  FreeTransferGrant,
  GameweekTransferSummary,
  ManagerTransferState,
  Player,
  Rules,
  Squad,
  TransferHistoryRecord,
  TransferPair,
} from '../types';
import { samePlayerIdentity } from './playerIdentity';
import { validateSquad } from './validation';

export const FREE_TRANSFERS_PER_GAMEWEEK = 1;
export const MAX_FREE_TRANSFERS = 5;
export const EXTRA_TRANSFER_POINTS_COST = 4;

export type TransferWindow = {
  matchdayId: string;
  matchdayNumber: number;
  matchdayName: string;
  status: string;
  deadline: Date | null;
};

export type TransferSummaryInput = {
  openingFreeTransfers: number;
  confirmedTransfersInGameweek: number;
  pendingTransfersCount: number;
};

export type TransferSummary = {
  openingFreeTransfers: number;
  confirmedTransfersInGameweek: number;
  pendingTransfersCount: number;
  totalTransfersInGameweek: number;
  availableFreeTransfersBeforeBatch: number;
  freeTransfersUsed: number;
  extraTransfers: number;
  pointsDeduction: number;
  remainingFreeTransfers: number;
  batchFreeTransfersUsed: number;
  batchExtraTransfers: number;
  batchPointsDeduction: number;
};

export type TransferValidationResult = {
  valid: boolean;
  errors: string[];
  nextSquad: Squad | null;
};

function clampFreeTransfers(value: number): number {
  if (!Number.isFinite(value)) return FREE_TRANSFERS_PER_GAMEWEEK;
  return Math.max(0, Math.min(MAX_FREE_TRANSFERS, Math.floor(value)));
}

/**
 * Calculates cumulative gameweek transfer usage, points deductions, and
 * incremental impact for a pending batch of transfers.
 */
export function calculateTransferSummary(input: TransferSummaryInput): TransferSummary {
  const openingFreeTransfers = clampFreeTransfers(input.openingFreeTransfers);
  const confirmedTransfersInGameweek = Math.max(
    0,
    Math.floor(input.confirmedTransfersInGameweek || 0),
  );
  const pendingTransfersCount = Math.max(0, Math.floor(input.pendingTransfersCount || 0));

  const freeTransfersUsedBeforeBatch = Math.min(
    confirmedTransfersInGameweek,
    openingFreeTransfers,
  );
  const availableFreeTransfersBeforeBatch = Math.max(
    0,
    openingFreeTransfers - freeTransfersUsedBeforeBatch,
  );
  const pointsDeductionBeforeBatch =
    Math.max(0, confirmedTransfersInGameweek - openingFreeTransfers) * EXTRA_TRANSFER_POINTS_COST;

  const totalTransfersInGameweek = confirmedTransfersInGameweek + pendingTransfersCount;
  const freeTransfersUsed = Math.min(totalTransfersInGameweek, openingFreeTransfers);
  const extraTransfers = Math.max(0, totalTransfersInGameweek - openingFreeTransfers);
  const pointsDeduction = extraTransfers * EXTRA_TRANSFER_POINTS_COST;
  const remainingFreeTransfers = openingFreeTransfers - freeTransfersUsed;

  const batchFreeTransfersUsed = freeTransfersUsed - freeTransfersUsedBeforeBatch;
  const batchExtraTransfers = Math.max(0, pendingTransfersCount - batchFreeTransfersUsed);
  const batchPointsDeduction = pointsDeduction - pointsDeductionBeforeBatch;

  return {
    openingFreeTransfers,
    confirmedTransfersInGameweek,
    pendingTransfersCount,
    totalTransfersInGameweek,
    availableFreeTransfersBeforeBatch,
    freeTransfersUsed,
    extraTransfers,
    pointsDeduction,
    remainingFreeTransfers,
    batchFreeTransfersUsed,
    batchExtraTransfers,
    batchPointsDeduction,
  };
}

/**
 * Next gameweek free transfers = min(5, remaining free transfers + 1).
 */
export function calculateNextGameweekFreeTransfers(remainingFreeTransfers: number): number {
  return Math.min(
    MAX_FREE_TRANSFERS,
    clampFreeTransfers(remainingFreeTransfers) + FREE_TRANSFERS_PER_GAMEWEEK,
  );
}

/**
 * Resolves a manager's effective free transfer opening balance and confirmed transfer
 * count for `targetMatchdayId` (`targetMatchdayNumber`), automatically rolling over
 * +1 FT per elapsed gameweek (capped at 5) once the previous gameweek has closed.
 */
export function resolveEffectiveTransferBalance(params: {
  transferState: ManagerTransferState | null;
  gwSummary: GameweekTransferSummary | null;
  targetMatchdayId: string;
  targetMatchdayNumber: number;
}): {
  openingFreeTransfers: number;
  confirmedTransfersInGw: number;
  needsRollover: boolean;
  ready: boolean;
} {
  const { transferState, gwSummary, targetMatchdayId, targetMatchdayNumber } = params;
  if (!transferState || !targetMatchdayId) {
    return {
      openingFreeTransfers: FREE_TRANSFERS_PER_GAMEWEEK,
      confirmedTransfersInGw: 0,
      needsRollover: false,
      ready: false,
    };
  }
  if (transferState.currentMatchdayId === targetMatchdayId) {
    return {
      openingFreeTransfers: gwSummary
        ? gwSummary.openingFreeTransfers
        : transferState.openingFreeTransfers,
      confirmedTransfersInGw: gwSummary
        ? gwSummary.transfersMade
        : transferState.transfersMadeInCurrentGw,
      needsRollover: false,
      ready: true,
    };
  }
  const steps = targetMatchdayNumber - transferState.currentMatchdayNumber;
  if (steps >= 1) {
    const rolledOver = Math.min(
      MAX_FREE_TRANSFERS,
      clampFreeTransfers(transferState.remainingFreeTransfers) + steps,
    );
    return {
      openingFreeTransfers: rolledOver,
      confirmedTransfersInGw: gwSummary ? gwSummary.transfersMade : 0,
      needsRollover: true,
      ready: true,
    };
  }
  return {
    openingFreeTransfers: transferState.openingFreeTransfers,
    confirmedTransfersInGw: 0,
    needsRollover: false,
    ready: false,
  };
}

/**
 * Formats the warning message shown before confirming transfers when a points hit applies.
 * Returns null when the manager has enough free transfers to cover the batch.
 */
export function formatTransferHitWarning(summary: TransferSummary): string | null {
  if (summary.batchPointsDeduction <= 0 || summary.pendingTransfersCount <= 0) return null;
  const transferWord = summary.pendingTransfersCount === 1 ? 'transfer' : 'transfers';
  const freeWord =
    summary.availableFreeTransfersBeforeBatch === 1 ? 'transfer' : 'transfers';
  return `You are making ${summary.pendingTransfersCount} ${transferWord}. You have ${summary.availableFreeTransfersBeforeBatch} free ${freeWord} available. This will cost you ${summary.batchPointsDeduction} points.`;
}

export function isTransferWindowOpen(window: Pick<TransferWindow, 'status' | 'deadline'>, now = new Date()): boolean {
  if (window.status !== 'draft') return false;
  if (!window.deadline || Number.isNaN(window.deadline.getTime())) return false;
  return window.deadline.getTime() > now.getTime();
}

/**
 * Replaces outgoing players with incoming players while preserving starting XI,
 * bench order, captain, and vice-captain slots.
 */
export function applyTransferPairsToSquad(squad: Squad, pairs: TransferPair[]): Squad {
  const replacementByOutId = new Map<string, string>();
  for (const pair of pairs) {
    replacementByOutId.set(pair.outPlayerId, pair.inPlayerId);
  }
  const mapId = (id: string) => replacementByOutId.get(id) ?? id;
  return {
    ...squad,
    playerIds: squad.playerIds.map(mapId),
    startingXI: squad.startingXI.map(mapId),
    benchPlayerIds: squad.benchPlayerIds.map(mapId),
    captainId: mapId(squad.captainId),
    viceCaptainId: mapId(squad.viceCaptainId),
  };
}

/**
 * Validates a batch of player replacements against deadline, position matching,
 * active pool eligibility, and all TOUCHLINE squad restrictions.
 */
export function validateTransferBatch(
  squad: Squad,
  pairs: TransferPair[],
  players: Player[],
  rules: Rules,
  window: Pick<TransferWindow, 'status' | 'deadline' | 'matchdayName'>,
  now = new Date(),
): TransferValidationResult {
  const errors: string[] = [];
  if (!isTransferWindowOpen(window, now)) {
    errors.push(
      window.status !== 'draft'
        ? `${window.matchdayName || 'This gameweek'} is closed for transfers.`
        : `The transfer deadline for ${window.matchdayName || 'this gameweek'} has passed.`,
    );
    return { valid: false, errors, nextSquad: null };
  }

  if (!pairs.length) {
    errors.push('Select at least one player replacement before confirming.');
    return { valid: false, errors, nextSquad: null };
  }

  const playersById = new Map(players.map((player) => [player.id, player]));
  const seenOutIds = new Set<string>();
  const seenInIds = new Set<string>();

  for (const pair of pairs) {
    if (!pair.outPlayerId || !pair.inPlayerId) {
      errors.push('Every transfer must include both an outgoing and an incoming player.');
      continue;
    }
    if (pair.outPlayerId === pair.inPlayerId) {
      errors.push('Outgoing and incoming players must be different.');
      continue;
    }
    if (seenOutIds.has(pair.outPlayerId)) {
      errors.push('The same squad player cannot be transferred out twice in one batch.');
      continue;
    }
    seenOutIds.add(pair.outPlayerId);

    if (seenInIds.has(pair.inPlayerId)) {
      errors.push('The same incoming player cannot be selected twice in one batch.');
      continue;
    }
    seenInIds.add(pair.inPlayerId);

    if (!squad.playerIds.includes(pair.outPlayerId)) {
      errors.push('All outgoing players must belong to your current squad.');
      continue;
    }

    const outPlayer = playersById.get(pair.outPlayerId);
    const inPlayer = playersById.get(pair.inPlayerId);
    if (!outPlayer) {
      errors.push(`Outgoing player ${pair.outPlayerId} is missing from the player pool.`);
      continue;
    }
    if (!inPlayer || !inPlayer.active || inPlayer.price <= 0) {
      errors.push(`${inPlayer?.name ?? 'Selected incoming player'} is not available for transfer.`);
      continue;
    }
    if (outPlayer.position !== inPlayer.position) {
      errors.push(
        `Invalid replacement: ${inPlayer.name} (${inPlayer.position}) must match ${outPlayer.name}'s position (${outPlayer.position}).`,
      );
    }
  }

  // Prevent incoming players who are already owned (unless being replaced, which would be a duplicate identity anyway).
  const remainingOwnedIds = squad.playerIds.filter((id) => !seenOutIds.has(id));
  const remainingOwnedPlayers = remainingOwnedIds
    .map((id) => playersById.get(id))
    .filter((player): player is Player => Boolean(player));

  for (const inId of seenInIds) {
    if (remainingOwnedIds.includes(inId)) {
      const playerName = playersById.get(inId)?.name ?? inId;
      errors.push(`${playerName} is already in your squad.`);
      continue;
    }
    const incoming = playersById.get(inId);
    if (
      incoming &&
      remainingOwnedPlayers.some((owned) => samePlayerIdentity(owned, incoming))
    ) {
      errors.push(`${incoming.name} is already in your squad.`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, nextSquad: null };
  }

  const nextSquad = applyTransferPairsToSquad(squad, pairs);
  const squadErrors = validateSquad(nextSquad, players, rules);
  if (squadErrors.length > 0) {
    return { valid: false, errors: squadErrors, nextSquad: null };
  }

  return { valid: true, errors: [], nextSquad };
}

/**
 * Checks idempotency / optimistic concurrency guards before committing a transfer batch.
 */
export function canAcceptTransferSubmission(params: {
  submissionId: string;
  lastSubmissionId?: string;
  expectedTransferVersion?: number;
  actualTransferVersion?: number;
}): { ok: boolean; reason?: string } {
  const { submissionId, lastSubmissionId, expectedTransferVersion, actualTransferVersion } = params;
  if (!submissionId.trim()) {
    return { ok: false, reason: 'Missing transfer submission identifier.' };
  }
  if (lastSubmissionId && lastSubmissionId === submissionId) {
    return { ok: false, reason: 'This transfer batch was already confirmed.' };
  }
  if (
    expectedTransferVersion !== undefined &&
    (actualTransferVersion ?? 0) !== expectedTransferVersion
  ) {
    return {
      ok: false,
      reason: 'Your squad changed since you opened the confirmation dialog. Review your updated squad and try again.',
    };
  }
  return { ok: true };
}

/**
 * Generates per-transfer history records for a confirmed batch, tracking sequential
 * transfer numbers within the gameweek and individual free vs extra (-4) status.
 */
export function buildTransferHistoryEntries(params: {
  uid: string;
  username: string;
  matchdayId: string;
  matchdayNumber: number;
  matchdayName: string;
  pairs: TransferPair[];
  playersById: Map<string, Player>;
  openingFreeTransfers: number;
  confirmedTransfersBeforeBatch: number;
  batchId: string;
  confirmedAtIso: string;
}): Array<Omit<TransferHistoryRecord, 'id'> & { id: string }> {
  const {
    uid,
    username,
    matchdayId,
    matchdayNumber,
    matchdayName,
    pairs,
    playersById,
    openingFreeTransfers,
    confirmedTransfersBeforeBatch,
    batchId,
    confirmedAtIso,
  } = params;
  const opening = clampFreeTransfers(openingFreeTransfers);

  return pairs.map((pair, index) => {
    const outPlayer = playersById.get(pair.outPlayerId)!;
    const inPlayer = playersById.get(pair.inPlayerId)!;
    const transferNumberInGameweek = confirmedTransfersBeforeBatch + index + 1;
    const usedFreeTransfer = transferNumberInGameweek <= opening;
    const isExtraTransfer = !usedFreeTransfer;
    return {
      id: `${matchdayId}_${uid}_${batchId}_${transferNumberInGameweek}`,
      uid,
      username,
      matchdayId,
      matchdayNumber,
      matchdayName,
      playerOutId: outPlayer.id,
      playerOutName: outPlayer.name,
      playerOutClub: outPlayer.club,
      playerOutPosition: outPlayer.position,
      playerOutPrice: outPlayer.price,
      playerInId: inPlayer.id,
      playerInName: inPlayer.name,
      playerInClub: inPlayer.club,
      playerInPosition: inPlayer.position,
      playerInPrice: inPlayer.price,
      confirmedAt: confirmedAtIso,
      transferNumberInGameweek,
      batchId,
      usedFreeTransfer,
      isExtraTransfer,
      pointsDeduction: isExtraTransfer ? EXTRA_TRANSFER_POINTS_COST : 0,
      status: 'confirmed',
    };
  });
}

export type InitialManagerInput = {
  uid: string;
  username: string;
  initialFreeTransfers?: number;
};

/**
 * Pure computation for existing-season initialization.
 * Skips managers who already have a transfer state, defaults to 1 FT, and never
 * awards free transfers for past gameweeks.
 */
export function computeInitialManagerStates(params: {
  managers: InitialManagerInput[];
  existingStateUids: Set<string>;
  targetMatchdayId: string;
  targetMatchdayNumber: number;
  defaultInitialFreeTransfers?: number;
  actorUid: string;
}): {
  states: ManagerTransferState[];
  summaries: GameweekTransferSummary[];
  grants: FreeTransferGrant[];
} {
  const defaultBalance = Math.max(
    1,
    clampFreeTransfers(params.defaultInitialFreeTransfers ?? FREE_TRANSFERS_PER_GAMEWEEK),
  );
  const states: ManagerTransferState[] = [];
  const summaries: GameweekTransferSummary[] = [];
  const grants: FreeTransferGrant[] = [];

  for (const manager of params.managers) {
    if (params.existingStateUids.has(manager.uid)) continue;
    const balance = Math.max(
      1,
      clampFreeTransfers(manager.initialFreeTransfers ?? defaultBalance),
    );
    states.push({
      uid: manager.uid,
      username: manager.username,
      currentMatchdayId: params.targetMatchdayId,
      currentMatchdayNumber: params.targetMatchdayNumber,
      openingFreeTransfers: balance,
      remainingFreeTransfers: balance,
      transfersMadeInCurrentGw: 0,
      pointsDeductionInCurrentGw: 0,
      initialMatchdayId: params.targetMatchdayId,
      initialMatchdayNumber: params.targetMatchdayNumber,
      lastGrantedMatchdayId: params.targetMatchdayId,
      lastGrantedMatchdayNumber: params.targetMatchdayNumber,
      isLegacyPreTransferManager: true,
      initializedBy: params.actorUid,
    });
    summaries.push({
      uid: manager.uid,
      username: manager.username,
      matchdayId: params.targetMatchdayId,
      matchdayNumber: params.targetMatchdayNumber,
      openingFreeTransfers: balance,
      transfersMade: 0,
      freeTransfersUsed: 0,
      extraTransfers: 0,
      pointsDeduction: 0,
      remainingFreeTransfers: balance,
    });
    grants.push({
      id: `${params.targetMatchdayId}_${manager.uid}`,
      uid: manager.uid,
      username: manager.username,
      matchdayId: params.targetMatchdayId,
      matchdayNumber: params.targetMatchdayNumber,
      previousRemainingFreeTransfers: 0,
      grantedAmount: balance,
      newAvailableFreeTransfers: balance,
      grantedBy: params.actorUid,
      grantType: 'season_initialization',
    });
  }

  return { states, summaries, grants };
}

/**
 * Pure computation for idempotent gameweek rollover (+1 FT up to max 5).
 * Ensures each manager receives at most one allowance grant per gameweek,
 * regardless of how many fixtures the gameweek contains or how many times
 * the rollover process is invoked.
 */
export function computeGameweekRolloverGrants(params: {
  states: ManagerTransferState[];
  existingGrantIds: Set<string>;
  targetMatchdayId: string;
  targetMatchdayNumber: number;
  actorUid: string;
}): {
  updatedStates: ManagerTransferState[];
  summaries: GameweekTransferSummary[];
  grants: FreeTransferGrant[];
} {
  const updatedStates: ManagerTransferState[] = [];
  const summaries: GameweekTransferSummary[] = [];
  const grants: FreeTransferGrant[] = [];

  for (const state of params.states) {
    const grantId = `${params.targetMatchdayId}_${state.uid}`;
    if (
      params.existingGrantIds.has(grantId) ||
      state.lastGrantedMatchdayId === params.targetMatchdayId
    ) {
      continue;
    }

    const previousRemaining = clampFreeTransfers(state.remainingFreeTransfers);
    const nextAvailable = calculateNextGameweekFreeTransfers(previousRemaining);
    const grantedAmount = Math.max(0, nextAvailable - previousRemaining);

    updatedStates.push({
      ...state,
      currentMatchdayId: params.targetMatchdayId,
      currentMatchdayNumber: params.targetMatchdayNumber,
      openingFreeTransfers: nextAvailable,
      remainingFreeTransfers: nextAvailable,
      transfersMadeInCurrentGw: 0,
      pointsDeductionInCurrentGw: 0,
      lastGrantedMatchdayId: params.targetMatchdayId,
      lastGrantedMatchdayNumber: params.targetMatchdayNumber,
    });
    summaries.push({
      uid: state.uid,
      username: state.username,
      matchdayId: params.targetMatchdayId,
      matchdayNumber: params.targetMatchdayNumber,
      openingFreeTransfers: nextAvailable,
      transfersMade: 0,
      freeTransfersUsed: 0,
      extraTransfers: 0,
      pointsDeduction: 0,
      remainingFreeTransfers: nextAvailable,
    });
    grants.push({
      id: grantId,
      uid: state.uid,
      username: state.username,
      matchdayId: params.targetMatchdayId,
      matchdayNumber: params.targetMatchdayNumber,
      previousRemainingFreeTransfers: previousRemaining,
      grantedAmount,
      newAvailableFreeTransfers: nextAvailable,
      grantedBy: params.actorUid,
      grantType: 'gameweek_rollover',
    });
  }

  return { updatedStates, summaries, grants };
}
