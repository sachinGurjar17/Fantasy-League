import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import type {
  GameweekTransferSummary,
  ManagerTransferState,
  Player,
  Rules,
  Squad,
  TransferHistoryRecord,
  TransferPair,
} from '../types';
import {
  buildTransferHistoryEntries,
  calculateTransferSummary,
  canAcceptTransferSubmission,
  computeGameweekRolloverGrants,
  computeInitialManagerStates,
  FREE_TRANSFERS_PER_GAMEWEEK,
  MAX_FREE_TRANSFERS,
  validateTransferBatch,
  type InitialManagerInput,
  type TransferSummary,
} from './transfers';
import { validateSquad } from './validation';

function parseDeadline(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'object' && value !== null && 'toDate' in value) {
    const d = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === 'string') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function sameRosterSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  return b.every((id) => setA.has(id));
}

async function commitBatchedWrites(
  db: Firestore,
  writers: Array<(batch: ReturnType<typeof writeBatch>) => void>,
) {
  const chunkSize = 350;
  for (let offset = 0; offset < writers.length; offset += chunkSize) {
    const batch = writeBatch(db);
    for (const write of writers.slice(offset, offset + chunkSize)) {
      write(batch);
    }
    await batch.commit();
  }
}

/**
 * Saves either a manager's initial 15-player squad (initializing them with 1 free
 * transfer and 0 transfers made) or lineup/captain changes on an existing squad
 * without counting any transfers.
 */
export async function saveSquadOrLineup(params: {
  db: Firestore;
  uid: string;
  username: string;
  matchdayId: string;
  squad: Squad;
  players: Player[];
  rules: Rules;
}): Promise<{ isInitialCreation: boolean }> {
  const { db, uid, username, matchdayId, squad, players, rules } = params;
  const errors = validateSquad(squad, players, rules);
  if (errors.length > 0) {
    throw new Error(errors[0]);
  }
  if (!matchdayId) {
    throw new Error('There is no open gameweek available for squad changes.');
  }

  const matchdayRef = doc(db, 'matchdays', matchdayId);
  const squadRef = doc(db, 'squads', uid);
  const snapshotRef = doc(db, 'matchdays', matchdayId, 'squads', uid);
  const stateRef = doc(db, 'managerTransferStates', uid);
  const summaryRef = doc(db, 'matchdays', matchdayId, 'transfers', uid);
  const grantRef = doc(db, 'freeTransferGrants', `${matchdayId}_${uid}`);

  return runTransaction(db, async (tx) => {
    const [matchdaySnap, squadSnap, stateSnap, summarySnap, grantSnap] = await Promise.all([
      tx.get(matchdayRef),
      tx.get(squadRef),
      tx.get(stateRef),
      tx.get(summaryRef),
      tx.get(grantRef),
    ]);

    if (!matchdaySnap.exists()) {
      throw new Error(`Gameweek ${matchdayId} is missing. Refresh the fixtures and try again.`);
    }
    const matchday = matchdaySnap.data();
    const matchdayName = String(matchday.name ?? matchdayId);
    const matchdayNumber = Number(matchday.number ?? 0);
    if (matchday.status !== 'draft') {
      throw new Error(`${matchdayName} is closed for squad changes.`);
    }
    const deadline = parseDeadline(matchday.deadline);
    if (!deadline || deadline.getTime() <= Date.now()) {
      throw new Error(`${matchdayName} deadline has passed. Squad changes are locked.`);
    }

    const exists = squadSnap.exists();
    const existingData = exists ? (squadSnap.data() as Squad) : null;

    if (exists && existingData && !sameRosterSet(existingData.playerIds ?? [], squad.playerIds)) {
      throw new Error(
        'Player changes must be confirmed through the Transfers tab so free transfers and points hits are tracked accurately.',
      );
    }

    const cleanSquadPayload = {
      playerIds: squad.playerIds,
      startingXI: squad.startingXI,
      benchPlayerIds: squad.benchPlayerIds,
      captainId: squad.captainId,
      viceCaptainId: squad.viceCaptainId,
      username,
      published: true,
      matchdayId,
      initialMatchdayId: existingData?.initialMatchdayId ?? matchdayId,
      initialMatchdayNumber:
        typeof existingData?.initialMatchdayNumber === 'number'
          ? existingData.initialMatchdayNumber
          : matchdayNumber,
      transferVersion: exists ? Number(existingData?.transferVersion ?? 0) : 0,
      updatedAt: serverTimestamp(),
    };

    tx.set(squadRef, cleanSquadPayload);
    tx.set(snapshotRef, {
      uid,
      username,
      matchdayId,
      matchdayNumber,
      playerIds: squad.playerIds,
      startingXI: squad.startingXI,
      benchPlayerIds: squad.benchPlayerIds,
      captainId: squad.captainId,
      viceCaptainId: squad.viceCaptainId,
      published: true,
      updatedAt: serverTimestamp(),
    });

    if (!exists) {
      if (!stateSnap.exists()) {
        tx.set(stateRef, {
          uid,
          username,
          currentMatchdayId: matchdayId,
          currentMatchdayNumber: matchdayNumber,
          openingFreeTransfers: FREE_TRANSFERS_PER_GAMEWEEK,
          remainingFreeTransfers: FREE_TRANSFERS_PER_GAMEWEEK,
          transfersMadeInCurrentGw: 0,
          pointsDeductionInCurrentGw: 0,
          initialMatchdayId: matchdayId,
          initialMatchdayNumber: matchdayNumber,
          lastGrantedMatchdayId: matchdayId,
          lastGrantedMatchdayNumber: matchdayNumber,
          initializedBy: 'self-signup',
          initializedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      if (!summarySnap.exists()) {
        tx.set(summaryRef, {
          uid,
          username,
          matchdayId,
          matchdayNumber,
          openingFreeTransfers: FREE_TRANSFERS_PER_GAMEWEEK,
          transfersMade: 0,
          freeTransfersUsed: 0,
          extraTransfers: 0,
          pointsDeduction: 0,
          remainingFreeTransfers: FREE_TRANSFERS_PER_GAMEWEEK,
          updatedAt: serverTimestamp(),
        });
      }
      if (!grantSnap.exists()) {
        tx.set(grantRef, {
          id: `${matchdayId}_${uid}`,
          uid,
          username,
          matchdayId,
          matchdayNumber,
          previousRemainingFreeTransfers: 0,
          grantedAmount: FREE_TRANSFERS_PER_GAMEWEEK,
          newAvailableFreeTransfers: FREE_TRANSFERS_PER_GAMEWEEK,
          grantedBy: uid,
          grantType: 'initial_squad_creation',
          grantedAt: serverTimestamp(),
        });
      }
    }

    return { isInitialCreation: !exists };
  });
}

/**
 * Atomically confirms a batch of transfers inside a Firestore transaction,
 * updating the squad, gameweek snapshot, free transfer balance, gameweek summary,
 * and transfer history records.
 */
export async function confirmTransferBatch(params: {
  db: Firestore;
  uid: string;
  username: string;
  matchdayId: string;
  pairs: TransferPair[];
  players: Player[];
  rules: Rules;
  submissionId: string;
  expectedTransferVersion: number;
}): Promise<{
  nextSquad: Squad;
  summary: TransferSummary;
  historyEntries: Array<Omit<TransferHistoryRecord, 'id'> & { id: string }>;
}> {
  const {
    db,
    uid,
    username,
    matchdayId,
    pairs,
    players,
    rules,
    submissionId,
    expectedTransferVersion,
  } = params;

  if (!matchdayId) {
    throw new Error('There is no open gameweek available for transfers.');
  }

  const playersById = new Map(players.map((p) => [p.id, p]));
  const matchdayRef = doc(db, 'matchdays', matchdayId);
  const squadRef = doc(db, 'squads', uid);
  const snapshotRef = doc(db, 'matchdays', matchdayId, 'squads', uid);
  const stateRef = doc(db, 'managerTransferStates', uid);
  const summaryRef = doc(db, 'matchdays', matchdayId, 'transfers', uid);

  return runTransaction(db, async (tx) => {
    const [matchdaySnap, squadSnap, stateSnap, summarySnap] = await Promise.all([
      tx.get(matchdayRef),
      tx.get(squadRef),
      tx.get(stateRef),
      tx.get(summaryRef),
    ]);

    if (!matchdaySnap.exists()) {
      throw new Error(`Gameweek ${matchdayId} was not found.`);
    }
    const matchday = matchdaySnap.data();
    const matchdayName = String(matchday.name ?? matchdayId);
    const matchdayNumber = Number(matchday.number ?? 0);
    const deadline = parseDeadline(matchday.deadline);

    if (!squadSnap.exists()) {
      throw new Error('Save your initial 15-player squad before making transfers.');
    }
    const existingSquad = squadSnap.data() as Squad;

    if (!stateSnap.exists()) {
      throw new Error(
        'Your transfer balance has not been initialized yet by the league administrator.',
      );
    }
    const state = stateSnap.data() as ManagerTransferState;
    if (state.currentMatchdayId !== matchdayId) {
      throw new Error(
        `Free transfers for ${matchdayName} have not been opened yet. Please wait for the administrator to open this gameweek.`,
      );
    }

    const existingSummary = summarySnap.exists()
      ? (summarySnap.data() as GameweekTransferSummary)
      : null;

    const submissionGuard = canAcceptTransferSubmission({
      submissionId,
      lastSubmissionId: existingSummary?.lastSubmissionId,
      expectedTransferVersion,
      actualTransferVersion: Number(existingSquad.transferVersion ?? 0),
    });
    if (!submissionGuard.ok) {
      throw new Error(submissionGuard.reason);
    }

    const validation = validateTransferBatch(existingSquad, pairs, players, rules, {
      status: String(matchday.status ?? ''),
      deadline,
      matchdayName,
    });
    if (!validation.valid || !validation.nextSquad) {
      throw new Error(validation.errors[0] ?? 'Transfer validation failed.');
    }

    const confirmedBeforeBatch = existingSummary
      ? existingSummary.transfersMade
      : Number(state.transfersMadeInCurrentGw ?? 0);
    const openingFreeTransfers = existingSummary
      ? existingSummary.openingFreeTransfers
      : Number(state.openingFreeTransfers ?? FREE_TRANSFERS_PER_GAMEWEEK);

    const summary = calculateTransferSummary({
      openingFreeTransfers,
      confirmedTransfersInGameweek: confirmedBeforeBatch,
      pendingTransfersCount: pairs.length,
    });

    const nextVersion = Number(existingSquad.transferVersion ?? 0) + 1;
    const confirmedAtIso = new Date().toISOString();
    const historyEntries = buildTransferHistoryEntries({
      uid,
      username: username || existingSquad.username || state.username,
      matchdayId,
      matchdayNumber,
      matchdayName,
      pairs,
      playersById,
      openingFreeTransfers,
      confirmedTransfersBeforeBatch: confirmedBeforeBatch,
      batchId: submissionId,
      confirmedAtIso,
    });

    const nextSquadPayload: Squad = {
      playerIds: validation.nextSquad.playerIds,
      startingXI: validation.nextSquad.startingXI,
      benchPlayerIds: validation.nextSquad.benchPlayerIds,
      captainId: validation.nextSquad.captainId,
      viceCaptainId: validation.nextSquad.viceCaptainId,
      username: username || existingSquad.username || state.username,
      published: true,
      matchdayId,
      ...(existingSquad.initialMatchdayId
        ? { initialMatchdayId: existingSquad.initialMatchdayId }
        : {}),
      ...(typeof existingSquad.initialMatchdayNumber === 'number'
        ? { initialMatchdayNumber: existingSquad.initialMatchdayNumber }
        : {}),
      transferVersion: nextVersion,
    };

    tx.set(squadRef, {
      ...nextSquadPayload,
      updatedAt: serverTimestamp(),
    });
    tx.set(snapshotRef, {
      uid,
      username: nextSquadPayload.username,
      matchdayId,
      matchdayNumber,
      playerIds: nextSquadPayload.playerIds,
      startingXI: nextSquadPayload.startingXI,
      benchPlayerIds: nextSquadPayload.benchPlayerIds,
      captainId: nextSquadPayload.captainId,
      viceCaptainId: nextSquadPayload.viceCaptainId,
      published: true,
      updatedAt: serverTimestamp(),
    });
    tx.set(
      stateRef,
      {
        remainingFreeTransfers: summary.remainingFreeTransfers,
        transfersMadeInCurrentGw: summary.totalTransfersInGameweek,
        pointsDeductionInCurrentGw: summary.pointsDeduction,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    tx.set(summaryRef, {
      uid,
      username: nextSquadPayload.username,
      matchdayId,
      matchdayNumber,
      openingFreeTransfers: summary.openingFreeTransfers,
      transfersMade: summary.totalTransfersInGameweek,
      freeTransfersUsed: summary.freeTransfersUsed,
      extraTransfers: summary.extraTransfers,
      pointsDeduction: summary.pointsDeduction,
      remainingFreeTransfers: summary.remainingFreeTransfers,
      lastSubmissionId: submissionId,
      updatedAt: serverTimestamp(),
    });

    for (const entry of historyEntries) {
      tx.set(doc(db, 'transferHistory', entry.id), {
        ...entry,
        confirmedAt: serverTimestamp(),
      });
    }

    return { nextSquad: nextSquadPayload, summary, historyEntries };
  });
}

/**
 * Admin-only: Initializes free transfer balances for existing managers without
 * retroactively awarding free transfers for past gameweeks, and backfills
 * missing gameweek snapshots for historical published gameweeks.
 */
export async function initializeSeasonTransfersAdmin(params: {
  db: Firestore;
  actorUid: string;
  targetMatchdayId: string;
  defaultInitialFreeTransfers: number;
  managers: InitialManagerInput[];
}): Promise<{ initializedCount: number; backfilledSnapshots: number }> {
  const { db, actorUid, targetMatchdayId, defaultInitialFreeTransfers, managers } = params;

  const [matchdaysSnap, squadsSnap, statesSnap] = await Promise.all([
    getDocs(collection(db, 'matchdays')),
    getDocs(query(collection(db, 'squads'), where('published', '==', true))),
    getDocs(collection(db, 'managerTransferStates')),
  ]);

  const targetMatchdayDoc = matchdaysSnap.docs.find((d) => d.id === targetMatchdayId);
  if (!targetMatchdayDoc) {
    throw new Error(`Target gameweek ${targetMatchdayId} was not found.`);
  }
  const targetMatchdayNumber = Number(targetMatchdayDoc.data().number ?? 0);
  const existingStateUids = new Set(statesSnap.docs.map((d) => d.id));

  const { states, summaries, grants } = computeInitialManagerStates({
    managers,
    existingStateUids,
    targetMatchdayId,
    targetMatchdayNumber,
    defaultInitialFreeTransfers,
    actorUid,
  });

  const squadByUid = new Map<string, Squad>(
    squadsSnap.docs.map((d) => [d.id, d.data() as Squad]),
  );

  // Backfill missing snapshots for published matchdays and the target matchday so
  // prior published gameweeks preserve pre-transfer squads once transfers begin.
  const snapshotMatchdays = matchdaysSnap.docs
    .filter((d) => d.id === targetMatchdayId || d.data().status === 'published')
    .map((d) => ({ id: d.id, number: Number(d.data().number ?? 0) }));

  const existingSnapshotsByMatchday = new Map<string, Set<string>>();
  await Promise.all(
    snapshotMatchdays.map(async (md) => {
      const snap = await getDocs(collection(db, 'matchdays', md.id, 'squads'));
      existingSnapshotsByMatchday.set(md.id, new Set(snap.docs.map((d) => d.id)));
    }),
  );

  const writers: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  let backfilledSnapshots = 0;

  for (const state of states) {
    writers.push((batch) => {
      batch.set(doc(db, 'managerTransferStates', state.uid), {
        ...state,
        initializedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
  }
  for (const summary of summaries) {
    writers.push((batch) => {
      batch.set(doc(db, 'matchdays', targetMatchdayId, 'transfers', summary.uid), {
        ...summary,
        updatedAt: serverTimestamp(),
      });
    });
  }
  for (const grant of grants) {
    writers.push((batch) => {
      batch.set(doc(db, 'freeTransferGrants', grant.id), {
        ...grant,
        grantedAt: serverTimestamp(),
      });
    });
  }

  for (const manager of managers) {
    const squad = squadByUid.get(manager.uid);
    if (!squad || !Array.isArray(squad.playerIds) || squad.playerIds.length === 0) continue;
    for (const md of snapshotMatchdays) {
      const existingUids = existingSnapshotsByMatchday.get(md.id);
      if (existingUids?.has(manager.uid)) continue;
      backfilledSnapshots += 1;
      writers.push((batch) => {
        batch.set(doc(db, 'matchdays', md.id, 'squads', manager.uid), {
          uid: manager.uid,
          username: manager.username,
          matchdayId: md.id,
          matchdayNumber: md.number,
          playerIds: squad.playerIds,
          startingXI: squad.startingXI,
          benchPlayerIds: squad.benchPlayerIds,
          captainId: squad.captainId,
          viceCaptainId: squad.viceCaptainId,
          published: true,
          updatedAt: serverTimestamp(),
        });
      });
    }
  }

  writers.push((batch) => {
    batch.set(
      doc(db, 'matchdays', targetMatchdayId),
      {
        freeTransfersGranted: true,
        freeTransfersGrantedAt: serverTimestamp(),
        freeTransfersGrantedBy: actorUid,
        freeTransfersGrantCount: grants.length,
      },
      { merge: true },
    );
    batch.set(
      doc(db, 'config', 'season'),
      {
        transfersInitialized: true,
        transfersInitializedAt: serverTimestamp(),
        transfersInitializedBy: actorUid,
        transfersInitialMatchdayId: targetMatchdayId,
        transfersDefaultInitialFreeTransfers: defaultInitialFreeTransfers,
        currentMatchdayId: targetMatchdayId,
      },
      { merge: true },
    );
    batch.set(doc(collection(db, 'transferAudit')), {
      action: 'season-transfers-initialized',
      actorUid,
      matchdayId: targetMatchdayId,
      reason: `Initialized transfers for ${states.length} existing manager(s) starting at ${targetMatchdayId} (default ${defaultInitialFreeTransfers} FT).`,
      after: {
        initializedCount: states.length,
        backfilledSnapshots,
        defaultInitialFreeTransfers,
        targetMatchdayId,
      },
      createdAt: serverTimestamp(),
    });
  });

  await commitBatchedWrites(db, writers);
  return { initializedCount: states.length, backfilledSnapshots };
}

/**
 * Admin-only, idempotent gameweek rollover: grants exactly +1 free transfer
 * (capped at 5) to each manager for `targetMatchdayId` if not already granted.
 */
export async function grantGameweekFreeTransfersAdmin(params: {
  db: Firestore;
  actorUid: string;
  targetMatchdayId: string;
  setAsCurrentMatchday?: boolean;
}): Promise<{ grantedCount: number; alreadyGranted: boolean }> {
  const { db, actorUid, targetMatchdayId, setAsCurrentMatchday = true } = params;

  const [matchdaySnap, statesSnap, existingGrantsSnap] = await Promise.all([
    getDoc(doc(db, 'matchdays', targetMatchdayId)),
    getDocs(collection(db, 'managerTransferStates')),
    getDocs(query(collection(db, 'freeTransferGrants'), where('matchdayId', '==', targetMatchdayId))),
  ]);

  if (!matchdaySnap.exists()) {
    throw new Error(`Gameweek ${targetMatchdayId} was not found.`);
  }
  const matchdayData = matchdaySnap.data();
  if (matchdayData.status !== 'draft') {
    throw new Error(`${String(matchdayData.name ?? targetMatchdayId)} is already published.`);
  }
  const targetMatchdayNumber = Number(matchdayData.number ?? 0);

  const states = statesSnap.docs.map((d) => d.data() as ManagerTransferState);
  const existingGrantIds = new Set(existingGrantsSnap.docs.map((d) => d.id));

  const { updatedStates, summaries, grants } = computeGameweekRolloverGrants({
    states,
    existingGrantIds,
    targetMatchdayId,
    targetMatchdayNumber,
    actorUid,
  });

  if (grants.length === 0 && matchdayData.freeTransfersGranted === true) {
    if (setAsCurrentMatchday) {
      await writeBatch(db)
        .set(doc(db, 'config', 'season'), { currentMatchdayId: targetMatchdayId }, { merge: true })
        .commit();
    }
    return { grantedCount: 0, alreadyGranted: true };
  }

  const writers: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

  for (const state of updatedStates) {
    writers.push((batch) => {
      batch.set(
        doc(db, 'managerTransferStates', state.uid),
        {
          ...state,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    });
  }
  for (const summary of summaries) {
    writers.push((batch) => {
      batch.set(doc(db, 'matchdays', targetMatchdayId, 'transfers', summary.uid), {
        ...summary,
        updatedAt: serverTimestamp(),
      });
    });
  }
  for (const grant of grants) {
    writers.push((batch) => {
      batch.set(doc(db, 'freeTransferGrants', grant.id), {
        ...grant,
        grantedAt: serverTimestamp(),
      });
    });
  }

  writers.push((batch) => {
    batch.set(
      doc(db, 'matchdays', targetMatchdayId),
      {
        freeTransfersGranted: true,
        freeTransfersGrantedAt: serverTimestamp(),
        freeTransfersGrantedBy: actorUid,
        freeTransfersGrantCount: existingGrantIds.size + grants.length,
      },
      { merge: true },
    );
    if (setAsCurrentMatchday) {
      batch.set(
        doc(db, 'config', 'season'),
        { currentMatchdayId: targetMatchdayId },
        { merge: true },
      );
    }
    batch.set(doc(collection(db, 'transferAudit')), {
      action: 'gameweek-free-transfers-granted',
      actorUid,
      matchdayId: targetMatchdayId,
      reason: `Granted +1 free transfer (max ${MAX_FREE_TRANSFERS}) for ${String(matchdayData.name ?? targetMatchdayId)} to ${grants.length} manager(s).`,
      after: {
        grantedCount: grants.length,
        skippedCount: states.length - grants.length,
        targetMatchdayId,
      },
      createdAt: serverTimestamp(),
    });
  });

  await commitBatchedWrites(db, writers);
  return {
    grantedCount: grants.length,
    alreadyGranted: grants.length === 0 && matchdayData.freeTransfersGranted === true,
  };
}

/**
 * Admin-only controlled correction: adjusts a manager's gameweek opening free
 * transfers and/or confirmed transfer count and recalculates points deduction
 * with a mandatory audit trail.
 */
export async function adminCorrectManagerTransfers(params: {
  db: Firestore;
  actorUid: string;
  targetUid: string;
  matchdayId: string;
  newOpeningFreeTransfers: number;
  newTransfersMade: number;
  reason: string;
}): Promise<TransferSummary> {
  const {
    db,
    actorUid,
    targetUid,
    matchdayId,
    newOpeningFreeTransfers,
    newTransfersMade,
    reason,
  } = params;

  if (!reason.trim()) {
    throw new Error('Provide a reason for this admin correction.');
  }

  const opening = Math.max(0, Math.min(MAX_FREE_TRANSFERS, Math.floor(newOpeningFreeTransfers)));
  const transfersMade = Math.max(0, Math.floor(newTransfersMade));
  const summary = calculateTransferSummary({
    openingFreeTransfers: opening,
    confirmedTransfersInGameweek: transfersMade,
    pendingTransfersCount: 0,
  });

  const stateRef = doc(db, 'managerTransferStates', targetUid);
  const summaryRef = doc(db, 'matchdays', matchdayId, 'transfers', targetUid);
  const matchdayRef = doc(db, 'matchdays', matchdayId);

  await runTransaction(db, async (tx) => {
    const [stateSnap, summarySnap, matchdaySnap] = await Promise.all([
      tx.get(stateRef),
      tx.get(summaryRef),
      tx.get(matchdayRef),
    ]);
    if (!matchdaySnap.exists()) {
      throw new Error(`Gameweek ${matchdayId} was not found.`);
    }
    const matchdayNumber = Number(matchdaySnap.data().number ?? 0);
    const prevState = stateSnap.exists() ? stateSnap.data() : null;
    const prevSummary = summarySnap.exists() ? summarySnap.data() : null;
    const username = String(prevSummary?.username ?? prevState?.username ?? targetUid);

    tx.set(
      summaryRef,
      {
        uid: targetUid,
        username,
        matchdayId,
        matchdayNumber,
        openingFreeTransfers: summary.openingFreeTransfers,
        transfersMade: summary.totalTransfersInGameweek,
        freeTransfersUsed: summary.freeTransfersUsed,
        extraTransfers: summary.extraTransfers,
        pointsDeduction: summary.pointsDeduction,
        remainingFreeTransfers: summary.remainingFreeTransfers,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );

    if (prevState && prevState.currentMatchdayId === matchdayId) {
      tx.set(
        stateRef,
        {
          openingFreeTransfers: summary.openingFreeTransfers,
          remainingFreeTransfers: summary.remainingFreeTransfers,
          transfersMadeInCurrentGw: summary.totalTransfersInGameweek,
          pointsDeductionInCurrentGw: summary.pointsDeduction,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    }

    tx.set(doc(collection(db, 'transferAudit')), {
      action: 'admin-transfer-correction',
      actorUid,
      targetUid,
      matchdayId,
      reason: reason.trim(),
      before: {
        state: prevState,
        summary: prevSummary,
      },
      after: {
        openingFreeTransfers: summary.openingFreeTransfers,
        transfersMade: summary.totalTransfersInGameweek,
        freeTransfersUsed: summary.freeTransfersUsed,
        extraTransfers: summary.extraTransfers,
        pointsDeduction: summary.pointsDeduction,
        remainingFreeTransfers: summary.remainingFreeTransfers,
      },
      createdAt: serverTimestamp(),
    });
  });

  return summary;
}

/**
 * Admin-only: Marks a transfer history record as reversed and updates the manager's
 * gameweek summary/balance accordingly, optionally restoring the outgoing player
 * in the squad when correcting a mistake.
 */
export async function adminReverseTransferRecord(params: {
  db: Firestore;
  actorUid: string;
  record: TransferHistoryRecord;
  restoreSquadPlayer: boolean;
  reason: string;
}): Promise<void> {
  const { db, actorUid, record, restoreSquadPlayer, reason } = params;
  if (!reason.trim()) {
    throw new Error('Provide a reason before reversing a transfer.');
  }
  if (record.status === 'reversed_by_admin') {
    throw new Error('This transfer record was already reversed.');
  }

  const historyRef = doc(db, 'transferHistory', record.id);
  const summaryRef = doc(db, 'matchdays', record.matchdayId, 'transfers', record.uid);
  const stateRef = doc(db, 'managerTransferStates', record.uid);
  const squadRef = doc(db, 'squads', record.uid);
  const snapshotRef = doc(db, 'matchdays', record.matchdayId, 'squads', record.uid);

  await runTransaction(db, async (tx) => {
    const [historySnap, summarySnap, stateSnap, squadSnap, snapshotSnap] = await Promise.all([
      tx.get(historyRef),
      tx.get(summaryRef),
      tx.get(stateRef),
      tx.get(squadRef),
      tx.get(snapshotRef),
    ]);

    if (!historySnap.exists()) {
      throw new Error('Transfer history record not found.');
    }
    if (historySnap.data().status === 'reversed_by_admin') {
      throw new Error('This transfer record was already reversed.');
    }

    const prevSummary = summarySnap.exists()
      ? (summarySnap.data() as GameweekTransferSummary)
      : null;
    const prevState = stateSnap.exists() ? (stateSnap.data() as ManagerTransferState) : null;

    const opening = prevSummary?.openingFreeTransfers ?? prevState?.openingFreeTransfers ?? 1;
    const currentCount = prevSummary?.transfersMade ?? prevState?.transfersMadeInCurrentGw ?? 1;
    const nextCount = Math.max(0, currentCount - 1);
    const nextSummary = calculateTransferSummary({
      openingFreeTransfers: opening,
      confirmedTransfersInGameweek: nextCount,
      pendingTransfersCount: 0,
    });

    tx.update(historyRef, {
      status: 'reversed_by_admin',
      adminNote: reason.trim(),
    });

    tx.set(
      summaryRef,
      {
        uid: record.uid,
        username: record.username,
        matchdayId: record.matchdayId,
        matchdayNumber: record.matchdayNumber,
        openingFreeTransfers: nextSummary.openingFreeTransfers,
        transfersMade: nextSummary.totalTransfersInGameweek,
        freeTransfersUsed: nextSummary.freeTransfersUsed,
        extraTransfers: nextSummary.extraTransfers,
        pointsDeduction: nextSummary.pointsDeduction,
        remainingFreeTransfers: nextSummary.remainingFreeTransfers,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );

    if (prevState && prevState.currentMatchdayId === record.matchdayId) {
      tx.set(
        stateRef,
        {
          remainingFreeTransfers: nextSummary.remainingFreeTransfers,
          transfersMadeInCurrentGw: nextSummary.totalTransfersInGameweek,
          pointsDeductionInCurrentGw: nextSummary.pointsDeduction,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    }

    const swapBack = (s: Squad): Squad | null => {
      if (!s.playerIds.includes(record.playerInId) || s.playerIds.includes(record.playerOutId)) {
        return null;
      }
      const mapId = (id: string) => (id === record.playerInId ? record.playerOutId : id);
      return {
        ...s,
        playerIds: s.playerIds.map(mapId),
        startingXI: s.startingXI.map(mapId),
        benchPlayerIds: s.benchPlayerIds.map(mapId),
        captainId: mapId(s.captainId),
        viceCaptainId: mapId(s.viceCaptainId),
      };
    };

    if (restoreSquadPlayer) {
      if (snapshotSnap.exists()) {
        const updatedSnapshot = swapBack(snapshotSnap.data() as Squad);
        if (updatedSnapshot) {
          tx.set(
            snapshotRef,
            {
              playerIds: updatedSnapshot.playerIds,
              startingXI: updatedSnapshot.startingXI,
              benchPlayerIds: updatedSnapshot.benchPlayerIds,
              captainId: updatedSnapshot.captainId,
              viceCaptainId: updatedSnapshot.viceCaptainId,
              updatedAt: serverTimestamp(),
            },
            { merge: true },
          );
        }
      }
      if (squadSnap.exists() && squadSnap.data().matchdayId === record.matchdayId) {
        const updatedCurrent = swapBack(squadSnap.data() as Squad);
        if (updatedCurrent) {
          tx.set(
            squadRef,
            {
              playerIds: updatedCurrent.playerIds,
              startingXI: updatedCurrent.startingXI,
              benchPlayerIds: updatedCurrent.benchPlayerIds,
              captainId: updatedCurrent.captainId,
              viceCaptainId: updatedCurrent.viceCaptainId,
              updatedAt: serverTimestamp(),
            },
            { merge: true },
          );
        }
      }
    }

    tx.set(doc(collection(db, 'transferAudit')), {
      action: 'admin-transfer-correction',
      actorUid,
      targetUid: record.uid,
      matchdayId: record.matchdayId,
      reason: reason.trim(),
      before: {
        transferRecordId: record.id,
        playerOut: record.playerOutId,
        playerIn: record.playerInId,
        summary: prevSummary,
      },
      after: {
        status: 'reversed_by_admin',
        restoreSquadPlayer,
        summary: {
          transfersMade: nextSummary.totalTransfersInGameweek,
          pointsDeduction: nextSummary.pointsDeduction,
          remainingFreeTransfers: nextSummary.remainingFreeTransfers,
        },
      },
      createdAt: serverTimestamp(),
    });
  });
}
