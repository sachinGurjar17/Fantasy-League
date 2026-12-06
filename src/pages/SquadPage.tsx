import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  Check,
  Clock3,
  History,
  Lock,
  Plus,
  RotateCcw,
  Search,
  Shirt,
  Wallet,
  X,
} from 'lucide-react';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { auth, db } from '../firebase';
import {
  DEFAULT_RULES,
  type GameweekTransferSummary,
  type ManagerTransferState,
  type Player,
  type Position,
  type Rules,
  type Squad,
  type TransferHistoryRecord,
  type TransferPair,
} from '../types';
import { validateSquad } from '../lib/validation';
import { usePlayerPool } from '../hooks/usePlayerPool';
import { PitchView } from '../components/squad/PitchView';
import { PlayerAvatar } from '../components/PlayerAvatar';
import { emptySquad } from '../app/model';
import { FixturesSection } from '../components/FixturesSection';
import { normalizeSeasonRules } from '../lib/seasonConfig';
import {
  applyTransferPairsToSquad,
  calculateTransferSummary,
  formatTransferHitWarning,
  isTransferWindowOpen,
  MAX_FREE_TRANSFERS,
  validateTransferBatch,
} from '../lib/transfers';
import { confirmTransferBatch, saveSquadOrLineup } from '../lib/transferService';
import { samePlayerIdentity } from '../lib/playerIdentity';
import { selectUpcomingMatchday } from '../lib/gameweeks';

const positionFilters = ['ALL', 'GK', 'DEF', 'MID', 'FWD'] as const;
type PositionFilter = (typeof positionFilters)[number];
type AddTarget = 'startingXI' | 'bench';
type SquadMode = 'lineup' | 'transfers' | 'history';

function isValidStartingFormation(playerIds: string[], playersById: Map<string, Player>) {
  const counts: Record<Position, number> = { GK: 0, DEF: 0, MID: 0, FWD: 0 };
  playerIds.forEach((id) => {
    const player = playersById.get(id);
    if (player) counts[player.position]++;
  });
  return (
    counts.GK === 1 &&
    counts.DEF >= 3 &&
    counts.DEF <= 5 &&
    counts.MID >= 2 &&
    counts.MID <= 5 &&
    counts.FWD >= 1 &&
    counts.FWD <= 3
  );
}

function makeSubmissionId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tx_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function parseFirestoreTime(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'toDate' in value) {
    const date = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(date.getTime()) ? '' : date.toISOString();
  }
  return '';
}

export function SquadBuilder() {
  const { players: squadPlayers, loading: playersLoading, error: playersError } = usePlayerPool();
  const [rules, setRules] = useState<Rules>(DEFAULT_RULES);
  const [matchdayName, setMatchdayName] = useState('Select a matchday');
  const [matchdayId, setMatchdayId] = useState('');
  const [matchdayStatus, setMatchdayStatus] = useState('draft');
  const [matchdayDeadline, setMatchdayDeadline] = useState<Date | null>(null);
  const [sessionUsername, setSessionUsername] = useState('');
  const [hasSavedSquad, setHasSavedSquad] = useState(false);
  const [savedSquad, setSavedSquad] = useState<Squad>(emptySquad);
  const [squad, setSquad] = useState<Squad>(emptySquad);
  const [mode, setMode] = useState<SquadMode>('lineup');

  const [transferState, setTransferState] = useState<ManagerTransferState | null>(null);
  const [gwSummary, setGwSummary] = useState<GameweekTransferSummary | null>(null);
  const [transferHistory, setTransferHistory] = useState<TransferHistoryRecord[]>([]);
  const [pendingPairs, setPendingPairs] = useState<TransferPair[]>([]);
  const [activeTransferOutId, setActiveTransferOutId] = useState('');
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [submissionId, setSubmissionId] = useState('');
  const [confirmingTransfers, setConfirmingTransfers] = useState(false);

  const [search, setSearch] = useState('');
  const [position, setPosition] = useState<PositionFilter>('ALL');
  const [addTarget, setAddTarget] = useState<AddTarget>('startingXI');
  const [swapPlayerId, setSwapPlayerId] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);

  const loadTransferData = useCallback(async (uid: string, activeMdId: string) => {
    if (!db) return;
    const firestore = db;
    try {
      const [stateSnap, summarySnap, historySnap] = await Promise.all([
        getDoc(doc(firestore, 'managerTransferStates', uid)),
        activeMdId
          ? getDoc(doc(firestore, 'matchdays', activeMdId, 'transfers', uid))
          : Promise.resolve(null),
        getDocs(query(collection(firestore, 'transferHistory'), where('uid', '==', uid))),
      ]);
      if (stateSnap.exists()) {
        setTransferState(stateSnap.data() as ManagerTransferState);
      } else {
        setTransferState(null);
      }
      if (summarySnap && summarySnap.exists()) {
        setGwSummary(summarySnap.data() as GameweekTransferSummary);
      } else {
        setGwSummary(null);
      }
      const records = historySnap.docs
        .map((d) => {
          const row = d.data();
          return {
            ...(row as Omit<TransferHistoryRecord, 'id' | 'confirmedAt'>),
            id: d.id,
            confirmedAt: parseFirestoreTime(row.confirmedAt),
          };
        })
        .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt));
      setTransferHistory(records);
    } catch (error) {
      console.error('Could not load transfer state', error);
    }
  }, []);

  useEffect(() => {
    if (!db) return;
    let active = true;
    const firestore = db;

    async function loadSeasonAndUser() {
      try {
        const [configSnapshot, matchdaySnapshot] = await Promise.all([
          getDoc(doc(firestore, 'config', 'season')),
          getDocs(collection(firestore, 'matchdays')),
        ]);
        if (!active) return;

        const config = configSnapshot.exists() ? configSnapshot.data() : {};
        setRules({ ...normalizeSeasonRules(config), deadline: '' });

        const matchdays = matchdaySnapshot.docs;
        const configuredMatchdayId =
          typeof config.currentMatchdayId === 'string' && config.currentMatchdayId
            ? config.currentMatchdayId
            : undefined;
        const candidates = matchdays.map((item) => {
          const data = item.data();
          const deadlineDate: Date | null = data.deadline?.toDate ? data.deadline.toDate() : null;
          return {
            id: item.id,
            number: Number(data.number ?? 0),
            status: String(data.status ?? 'draft'),
            deadlineMs: deadlineDate ? deadlineDate.getTime() : null,
            autoGenerated: data.autoGenerated === true,
            doc: item,
          };
        });
        const selectedCandidate = selectUpcomingMatchday(candidates, configuredMatchdayId);
        const selectedMatchday = selectedCandidate?.doc;

        let activeMdId = '';
        if (selectedMatchday) {
          const value = selectedMatchday.data();
          activeMdId = selectedMatchday.id;
          setMatchdayId(selectedMatchday.id);
          setMatchdayName(String(value.name ?? selectedMatchday.id));
          setMatchdayStatus(String(value.status ?? 'draft'));
          const deadlineDate = value.deadline?.toDate ? value.deadline.toDate() : null;
          setMatchdayDeadline(deadlineDate);
          if (deadlineDate) {
            setRules((previous) => ({
              ...previous,
              deadline: deadlineDate.toISOString(),
            }));
          }
        } else {
          setMatchdayName('No open gameweek');
          setMatchdayStatus('closed');
          setMatchdayDeadline(null);
        }

        const user = auth?.currentUser;
        if (user) {
          const [userSnap, squadSnap] = await Promise.all([
            getDoc(doc(firestore, 'users', user.uid)),
            getDoc(doc(firestore, 'squads', user.uid)),
          ]);
          if (!active) return;
          if (userSnap.exists()) {
            setSessionUsername(String(userSnap.data().username ?? ''));
          }
          if (squadSnap.exists()) {
            const loaded = squadSnap.data() as Squad;
            setSavedSquad(loaded);
            setSquad(loaded);
            setHasSavedSquad(true);
          }
          await loadTransferData(user.uid, activeMdId);
        }
      } catch (error) {
        console.error('Could not load season matchday', error);
      }
    }

    void loadSeasonAndUser();
    return () => {
      active = false;
    };
  }, [loadTransferData]);

  const playersById = useMemo(
    () => new Map(squadPlayers.map((player) => [player.id, player])),
    [squadPlayers],
  );

  const windowOpen = useMemo(
    () =>
      Boolean(matchdayId) &&
      isTransferWindowOpen({ status: matchdayStatus, deadline: matchdayDeadline }),
    [matchdayId, matchdayStatus, matchdayDeadline],
  );

  const projectedSquad = useMemo(() => {
    if (mode !== 'transfers' || !hasSavedSquad || pendingPairs.length === 0) return squad;
    return applyTransferPairsToSquad(savedSquad, pendingPairs);
  }, [mode, hasSavedSquad, pendingPairs, squad, savedSquad]);

  const displayedSquad = mode === 'transfers' && hasSavedSquad ? projectedSquad : squad;

  const selectedPlayers = displayedSquad.playerIds
    .map((id) => playersById.get(id))
    .filter((player): player is Player => Boolean(player));
  const usedBudget = selectedPlayers.reduce((total, player) => total + player.price, 0);
  const remainingBudget = rules.startingBudget - usedBudget;
  const validationErrors = validateSquad(displayedSquad, squadPlayers, rules);

  const transfersReadyForGameweek = Boolean(
    hasSavedSquad &&
      transferState &&
      matchdayId &&
      transferState.currentMatchdayId === matchdayId,
  );

  const openingFreeTransfers = gwSummary
    ? gwSummary.openingFreeTransfers
    : (transferState?.openingFreeTransfers ?? 1);
  const confirmedTransfersInGw = gwSummary
    ? gwSummary.transfersMade
    : (transferState?.currentMatchdayId === matchdayId
        ? transferState.transfersMadeInCurrentGw
        : 0);

  const transferSummary = useMemo(
    () =>
      calculateTransferSummary({
        openingFreeTransfers,
        confirmedTransfersInGameweek: confirmedTransfersInGw,
        pendingTransfersCount: pendingPairs.length,
      }),
    [openingFreeTransfers, confirmedTransfersInGw, pendingPairs.length],
  );

  const hitWarning = useMemo(() => formatTransferHitWarning(transferSummary), [transferSummary]);

  const transferValidation = useMemo(() => {
    if (!hasSavedSquad || pendingPairs.length === 0) {
      return { valid: false, errors: [] as string[], nextSquad: null };
    }
    return validateTransferBatch(savedSquad, pendingPairs, squadPlayers, rules, {
      status: matchdayStatus,
      deadline: matchdayDeadline,
      matchdayName,
    });
  }, [hasSavedSquad, pendingPairs, savedSquad, squadPlayers, rules, matchdayStatus, matchdayDeadline, matchdayName]);

  const activeOutPlayer = activeTransferOutId ? playersById.get(activeTransferOutId) : undefined;

  const pendingInIds = useMemo(
    () => new Set(pendingPairs.map((pair) => pair.inPlayerId)),
    [pendingPairs],
  );
  const pendingOutByInId = useMemo(
    () => new Map(pendingPairs.map((pair) => [pair.inPlayerId, pair.outPlayerId])),
    [pendingPairs],
  );

  const effectivePositionFilter: PositionFilter =
    mode === 'transfers' && activeOutPlayer ? activeOutPlayer.position : position;

  const filteredPlayers = squadPlayers.filter(
    (player) =>
      player.active &&
      (effectivePositionFilter === 'ALL' || player.position === effectivePositionFilter) &&
      `${player.name} ${player.club}`.toLowerCase().includes(search.toLowerCase()),
  );

  function switchMode(nextMode: SquadMode) {
    setMessage('');
    setSwapPlayerId('');
    setActiveTransferOutId('');
    setMode(nextMode);
  }

  function togglePlayer(player: Player) {
    setMessage('');
    if (hasSavedSquad) {
      if (mode !== 'transfers') {
        setMessage('Use the Transfers tab to replace players in your saved squad.');
        return;
      }
      selectIncomingTransferPlayer(player);
      return;
    }

    if (squad.playerIds.includes(player.id)) {
      setSwapPlayerId('');
      const playerIds = squad.playerIds.filter((id) => id !== player.id);
      setSquad({
        ...squad,
        playerIds,
        startingXI: squad.startingXI.filter((id) => id !== player.id),
        benchPlayerIds: squad.benchPlayerIds.filter((id) => id !== player.id),
        captainId: squad.captainId === player.id ? '' : squad.captainId,
        viceCaptainId: squad.viceCaptainId === player.id ? '' : squad.viceCaptainId,
      });
      return;
    }
    if (squad.playerIds.length >= rules.squadSize) {
      setMessage('Your squad is full. Remove a player before adding another.');
      return;
    }
    const samePosition = squad.playerIds.filter(
      (id) => playersById.get(id)?.position === player.position,
    ).length;
    if (samePosition >= rules.positionLimits[player.position]) {
      setMessage(
        `You can select up to ${rules.positionLimits[player.position]} ${player.position} players.`,
      );
      return;
    }
    const sameClub = squad.playerIds.filter(
      (id) => playersById.get(id)?.club.trim().toLowerCase() === player.club.trim().toLowerCase(),
    ).length;
    if (sameClub >= rules.maxPlayersPerClub) {
      setMessage(`You can select up to ${rules.maxPlayersPerClub} players from ${player.club}.`);
      return;
    }
    if (usedBudget + player.price > rules.startingBudget) {
      setMessage(`That selection exceeds your ${rules.startingBudget.toFixed(1)} credit budget.`);
      return;
    }
    if (addTarget === 'startingXI') {
      if (squad.startingXI.length >= rules.startingXI) {
        setMessage(
          'Your starting XI is full. Choose Bench above the player list to add a substitute.',
        );
        return;
      }
      const starterLimits: Record<Position, number> = { GK: 1, DEF: 5, MID: 5, FWD: 3 };
      const samePositionStarters = squad.startingXI.filter(
        (id) => playersById.get(id)?.position === player.position,
      ).length;
      if (samePositionStarters >= starterLimits[player.position]) {
        setMessage(`Your XI already has the maximum number of ${player.position} players.`);
        return;
      }
      if (
        squad.startingXI.length + 1 === rules.startingXI &&
        !isValidStartingFormation([...squad.startingXI, player.id], playersById)
      ) {
        setMessage(
          'That would complete an invalid formation. Fill the open position slots on the pitch first.',
        );
        return;
      }
    } else if (squad.benchPlayerIds.length >= rules.squadSize - rules.startingXI) {
      setMessage('Your bench is full. Add this player to your starting XI instead.');
      return;
    }
    setSquad((previous) => ({
      ...previous,
      playerIds: [...previous.playerIds, player.id],
      startingXI:
        addTarget === 'startingXI' ? [...previous.startingXI, player.id] : previous.startingXI,
      benchPlayerIds:
        addTarget === 'bench' ? [...previous.benchPlayerIds, player.id] : previous.benchPlayerIds,
    }));
  }

  function handleSelectOutgoingForTransfer(displayedPlayerId: string) {
    setMessage('');
    if (!windowOpen) {
      setMessage('The gameweek deadline has passed. Transfers are locked.');
      return;
    }
    if (!transfersReadyForGameweek) {
      setMessage(
        transferState
          ? `Transfers for ${matchdayName} are awaiting gameweek rollover by the administrator.`
          : 'Transfers are awaiting season activation by the administrator.',
      );
      return;
    }
    // If the tapped player is already a pending incoming player, map back to the original saved slot.
    const originalOutId = pendingOutByInId.get(displayedPlayerId) ?? displayedPlayerId;
    if (activeTransferOutId === originalOutId) {
      setActiveTransferOutId('');
      return;
    }
    setActiveTransferOutId(originalOutId);
    const targetPlayer = playersById.get(originalOutId);
    if (targetPlayer) {
      setPosition(targetPlayer.position);
    }
  }

  function selectIncomingTransferPlayer(incoming: Player) {
    setMessage('');
    if (!windowOpen) {
      setMessage('The gameweek deadline has passed. Transfers are locked.');
      return;
    }
    if (!transfersReadyForGameweek) {
      setMessage('Transfers are not active for this gameweek yet.');
      return;
    }
    if (!activeTransferOutId) {
      setMessage('First tap a player on your pitch or bench to choose who to transfer out.');
      return;
    }
    const outPlayer = playersById.get(activeTransferOutId);
    if (!outPlayer) {
      setActiveTransferOutId('');
      return;
    }
    if (incoming.id === outPlayer.id) {
      // Reverting an existing pending change on this slot before confirmation.
      setPendingPairs((previous) => previous.filter((pair) => pair.outPlayerId !== outPlayer.id));
      setActiveTransferOutId('');
      return;
    }
    if (incoming.position !== outPlayer.position) {
      setMessage(
        `Invalid replacement: ${incoming.name} (${incoming.position}) must match ${outPlayer.name}'s position (${outPlayer.position}).`,
      );
      return;
    }

    const nextPairs = [
      ...pendingPairs.filter((pair) => pair.outPlayerId !== outPlayer.id),
      { outPlayerId: outPlayer.id, inPlayerId: incoming.id },
    ];
    const check = validateTransferBatch(savedSquad, nextPairs, squadPlayers, rules, {
      status: matchdayStatus,
      deadline: matchdayDeadline,
      matchdayName,
    });
    if (!check.valid) {
      setMessage(check.errors[0] ?? 'That replacement is not allowed.');
      return;
    }

    setPendingPairs(nextPairs);
    setActiveTransferOutId('');
    setPosition('ALL');
  }

  function removePendingPair(outPlayerId: string) {
    setPendingPairs((previous) => previous.filter((pair) => pair.outPlayerId !== outPlayerId));
    if (activeTransferOutId === outPlayerId) {
      setActiveTransferOutId('');
    }
    setMessage('');
  }

  function toggleStarter(playerId: string) {
    if (mode === 'transfers' && hasSavedSquad) {
      handleSelectOutgoingForTransfer(playerId);
      return;
    }
    setMessage('');
    if (squad.startingXI.includes(playerId)) {
      if (squad.startingXI.length >= rules.startingXI) {
        setSwapPlayerId((current) => (current === playerId ? '' : playerId));
        setMessage(
          swapPlayerId === playerId
            ? 'Swap cancelled.'
            : `Now tap a substitute to swap with ${playersById.get(playerId)?.name ?? 'this player'}.`,
        );
        return;
      }
      if (squad.benchPlayerIds.length >= rules.squadSize - rules.startingXI) {
        setMessage(
          'Your bench is full. Tap a substitute first, or remove a player from the squad.',
        );
        return;
      }
      setSwapPlayerId('');
      setSquad((previous) => ({
        ...previous,
        startingXI: previous.startingXI.filter((id) => id !== playerId),
        benchPlayerIds: [...previous.benchPlayerIds, playerId],
        captainId: previous.captainId === playerId ? '' : previous.captainId,
        viceCaptainId: previous.viceCaptainId === playerId ? '' : previous.viceCaptainId,
      }));
      return;
    }
    if (swapPlayerId) {
      const benchIndex = squad.benchPlayerIds.indexOf(playerId);
      if (benchIndex >= 0) {
        const nextStartingXI = squad.startingXI.map((id) => (id === swapPlayerId ? playerId : id));
        if (!isValidStartingFormation(nextStartingXI, playersById)) {
          setSwapPlayerId('');
          setMessage(
            'That swap would leave an invalid formation. Choose a substitute in the same position.',
          );
          return;
        }
        const swapOutPlayer = playersById.get(swapPlayerId);
        setSquad((previous) => {
          const benchPlayerIds = [...previous.benchPlayerIds];
          benchPlayerIds[benchIndex] = swapPlayerId;
          return {
            ...previous,
            startingXI: nextStartingXI,
            benchPlayerIds,
            captainId: previous.captainId === swapPlayerId ? '' : previous.captainId,
            viceCaptainId: previous.viceCaptainId === swapPlayerId ? '' : previous.viceCaptainId,
          };
        });
        setSwapPlayerId('');
        const swappedInPlayer = playersById.get(playerId);
        setMessage(
          swapOutPlayer && swappedInPlayer
            ? `${swapOutPlayer.name} swapped with ${swappedInPlayer.name}.`
            : 'Substitution complete.',
        );
        return;
      }
      setSwapPlayerId('');
    }
    if (squad.startingXI.length >= rules.startingXI) {
      setMessage('Your starting XI is full. Tap a starter, then tap this substitute to swap.');
      return;
    }
    const player = playersById.get(playerId);
    if (player) {
      const starterLimits: Record<Position, number> = { GK: 1, DEF: 5, MID: 5, FWD: 3 };
      const samePositionStarters = squad.startingXI.filter(
        (id) => playersById.get(id)?.position === player.position,
      ).length;
      if (samePositionStarters >= starterLimits[player.position]) {
        setMessage(`Your XI already has the maximum number of ${player.position} players.`);
        return;
      }
      if (
        squad.startingXI.length + 1 === rules.startingXI &&
        !isValidStartingFormation([...squad.startingXI, playerId], playersById)
      ) {
        setMessage(
          'That would complete an invalid formation. Choose a substitute who fills an open position.',
        );
        return;
      }
    }
    setSquad((previous) => ({
      ...previous,
      startingXI: [...previous.startingXI, playerId],
      benchPlayerIds: previous.benchPlayerIds.filter((id) => id !== playerId),
    }));
  }

  function setCaptain(field: 'captainId' | 'viceCaptainId', value: string) {
    setSquad((previous) => ({ ...previous, [field]: value }));
  }

  function moveBenchPlayer(playerId: string, offset: -1 | 1) {
    setSquad((previous) => {
      const index = previous.benchPlayerIds.indexOf(playerId);
      const nextIndex = index + offset;
      if (index < 0 || nextIndex < 0 || nextIndex >= previous.benchPlayerIds.length)
        return previous;
      const benchPlayerIds = [...previous.benchPlayerIds];
      [benchPlayerIds[index], benchPlayerIds[nextIndex]] = [
        benchPlayerIds[nextIndex],
        benchPlayerIds[index],
      ];
      return { ...previous, benchPlayerIds };
    });
  }

  function choosePitchSlot(pos: Position) {
    setPosition(pos);
    setAddTarget('startingXI');
    setMessage('');
  }

  function chooseBenchSlot() {
    setPosition('ALL');
    setAddTarget('bench');
    setMessage('');
  }

  async function saveSquad() {
    const errors = validateSquad(squad, squadPlayers, rules);
    if (errors.length) {
      setMessage(errors[0]);
      return;
    }
    if (!db || !auth?.currentUser) {
      setMessage('Connect Firebase before saving your squad.');
      return;
    }
    if (!matchdayId || !windowOpen) {
      setMessage('The gameweek deadline has passed. Squad changes are locked.');
      return;
    }

    setSaving(true);
    setMessage('');
    try {
      const result = await saveSquadOrLineup({
        db,
        uid: auth.currentUser.uid,
        username: sessionUsername,
        matchdayId,
        squad,
        players: squadPlayers,
        rules,
      });
      const updatedSquad: Squad = {
        ...squad,
        username: sessionUsername,
        published: true,
        matchdayId,
        transferVersion: Number(savedSquad.transferVersion ?? 0),
      };
      setSavedSquad(updatedSquad);
      setSquad(updatedSquad);
      setHasSavedSquad(true);
      await loadTransferData(auth.currentUser.uid, matchdayId);
      setMessage(
        result.isInitialCreation
          ? 'Your initial squad is saved with 1 free transfer available.'
          : 'Your line-up is saved. Changing starters, bench order, or captains does not use transfers.',
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unable to save your squad.';
      setMessage(detail);
    } finally {
      setSaving(false);
    }
  }

  function openConfirmTransfersModal() {
    if (!transferValidation.valid || pendingPairs.length === 0) return;
    setSubmissionId(makeSubmissionId());
    setConfirmModalOpen(true);
  }

  async function handleConfirmTransfers() {
    if (!db || !auth?.currentUser || confirmingTransfers || !submissionId) return;
    setConfirmingTransfers(true);
    setMessage('');
    try {
      const result = await confirmTransferBatch({
        db,
        uid: auth.currentUser.uid,
        username: sessionUsername,
        matchdayId,
        pairs: pendingPairs,
        players: squadPlayers,
        rules,
        submissionId,
        expectedTransferVersion: Number(savedSquad.transferVersion ?? 0),
      });
      setSavedSquad(result.nextSquad);
      setSquad(result.nextSquad);
      setPendingPairs([]);
      setActiveTransferOutId('');
      setConfirmModalOpen(false);
      setSubmissionId('');
      await loadTransferData(auth.currentUser.uid, matchdayId);
      setMessage(
        result.summary.batchPointsDeduction > 0
          ? `Confirmed ${pendingPairs.length} transfer(s) saved. Gameweek deduction: -${result.summary.batchPointsDeduction} points.`
          : `Confirmed ${pendingPairs.length} free transfer(s) saved.`,
      );
    } catch (error) {
      setConfirmModalOpen(false);
      setMessage(error instanceof Error ? error.message : 'Could not confirm transfers.');
    } finally {
      setConfirmingTransfers(false);
    }
  }

  const displayedCost = usedBudget.toFixed(1);
  const starterCounts: Record<Position, number> = { GK: 0, DEF: 0, MID: 0, FWD: 0 };
  displayedSquad.startingXI.forEach((id) => {
    const player = playersById.get(id);
    if (player) starterCounts[player.position]++;
  });
  const formationLabel =
    displayedSquad.startingXI.length === rules.startingXI
      ? `${starterCounts.DEF}-${starterCounts.MID}-${starterCounts.FWD}`
      : 'Build your formation';

  // When replacing `activeOutPlayer`, calculate the projected squad without that single slot
  // so budget and club-limit checks accurately show who is eligible.
  const transferCandidateEligibility = useMemo(() => {
    if (mode !== 'transfers' || !activeOutPlayer) return null;
    const withoutActiveOut = projectedSquad.playerIds.filter(
      (id) => id !== activeOutPlayer.id && id !== pendingPairs.find((p) => p.outPlayerId === activeOutPlayer.id)?.inPlayerId,
    );
    const remainingClubCounts = new Map<string, number>();
    let baseCost = 0;
    for (const id of withoutActiveOut) {
      const p = playersById.get(id);
      if (!p) continue;
      baseCost += p.price;
      const clubKey = p.club.trim().toLowerCase();
      remainingClubCounts.set(clubKey, (remainingClubCounts.get(clubKey) ?? 0) + 1);
    }
    const ownedWithoutOut = withoutActiveOut
      .map((id) => playersById.get(id))
      .filter((p): p is Player => Boolean(p));
    return {
      maxAffordablePrice: Number((rules.startingBudget - baseCost).toFixed(2)),
      remainingClubCounts,
      ownedIdSet: new Set(withoutActiveOut),
      ownedPlayers: ownedWithoutOut,
    };
  }, [mode, activeOutPlayer, projectedSquad.playerIds, pendingPairs, playersById, rules.startingBudget]);

  return (
    <div className="container page squad-page">
      <header className="squad-page-header">
        <div>
          <div className="eyebrow">
            SQUAD SELECTION <span className="eyebrow-rule" /> {matchdayName.toUpperCase()}
          </div>
          <h1>{mode === 'transfers' ? 'Make transfers' : mode === 'history' ? 'Transfer history' : 'Pick your team'}</h1>
          <p>
            {hasSavedSquad
              ? 'Manage your starting XI and captains, or confirm transfers before the gameweek deadline.'
              : 'Build your 15, arrange your starting XI, and choose a captain for this gameweek.'}
          </p>
        </div>
        <div className="squad-header-budget">
          <span>REMAINING BUDGET</span>
          <strong>
            {remainingBudget.toFixed(1)} <small>CR</small>
          </strong>
          <span>
            {displayedCost} / {rules.startingBudget.toFixed(1)} used
          </span>
        </div>
      </header>

      {hasSavedSquad && (
        <div className="squad-mode-tabs" role="tablist" aria-label="Squad management sections">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'lineup'}
            className={mode === 'lineup' ? 'active' : ''}
            onClick={() => switchMode('lineup')}
          >
            <Shirt size={15} /> Line-up &amp; Captain
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'transfers'}
            className={mode === 'transfers' ? 'active' : ''}
            onClick={() => switchMode('transfers')}
          >
            <ArrowLeftRight size={15} /> Transfers
            {transferState && (
              <span className="tab-badge">
                {transferSummary.availableFreeTransfersBeforeBatch}/{MAX_FREE_TRANSFERS} FT
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'history'}
            className={mode === 'history' ? 'active' : ''}
            onClick={() => switchMode('history')}
          >
            <History size={15} /> Transfer history
            {transferHistory.length > 0 && (
              <span className="tab-badge">{transferHistory.length}</span>
            )}
          </button>
        </div>
      )}

      {!windowOpen && matchdayId && (
        <div className="squad-lock-banner" role="status">
          <Lock size={16} />
          <span>
            <strong>{matchdayName} transfer window is closed.</strong>{' '}
            {matchdayStatus === 'published'
              ? 'This gameweek has been published.'
              : 'The gameweek deadline has passed.'}{' '}
            Your confirmed squad snapshot and transfer history are locked until the next gameweek opens.
          </span>
        </div>
      )}

      {message && (
        <div
          className={`squad-feedback${
            message.toLowerCase().includes('saved') || message.toLowerCase().includes('confirmed')
              ? ' success'
              : ''
          }`}
          role="status"
          aria-live="polite"
        >
          {message}
        </div>
      )}

      <FixturesSection className="squad-fixtures" />

      {mode === 'history' && hasSavedSquad ? (
        <section className="transfer-history-panel">
          <div className="transfer-summary-grid">
            <div className="transfer-summary-tile">
              <span>FREE TRANSFERS AVAILABLE</span>
              <strong>
                {transferSummary.availableFreeTransfersBeforeBatch}/{MAX_FREE_TRANSFERS}
              </strong>
              <small>Opening balance: {transferSummary.openingFreeTransfers}</small>
            </div>
            <div className="transfer-summary-tile">
              <span>TRANSFERS THIS GAMEWEEK</span>
              <strong>{confirmedTransfersInGw}</strong>
              <small>
                {gwSummary?.freeTransfersUsed ?? transferSummary.freeTransfersUsed} free ·{' '}
                {gwSummary?.extraTransfers ?? transferSummary.extraTransfers} extra
              </small>
            </div>
            <div className="transfer-summary-tile">
              <span>GAMEWEEK DEDUCTION</span>
              <strong>
                {(gwSummary?.pointsDeduction ?? transferSummary.pointsDeduction) > 0
                  ? `−${gwSummary?.pointsDeduction ?? transferSummary.pointsDeduction} pts`
                  : '0 pts'}
              </strong>
              <small>Applied to gameweek total</small>
            </div>
            <div className="transfer-summary-tile">
              <span>REMAINING FREE TRANSFERS</span>
              <strong>
                {gwSummary?.remainingFreeTransfers ?? transferSummary.remainingFreeTransfers}/
                {MAX_FREE_TRANSFERS}
              </strong>
              <small>Before next gameweek +1 allowance</small>
            </div>
          </div>

          <div className="admin-card transfer-history-card">
            <div className="card-heading">
              <div>
                <h3>Confirmed transfers</h3>
                <p>Every confirmed transfer batch, free/extra classification, and points deduction.</p>
              </div>
              <button
                type="button"
                className="button small secondary"
                onClick={() => switchMode('transfers')}
              >
                Go to Transfers <ArrowRight size={14} />
              </button>
            </div>
            {transferHistory.length === 0 ? (
              <div className="empty-data-state">
                <strong>No transfers confirmed yet</strong>
                <span>Confirmed player replacements will appear here with timestamps and points costs.</span>
              </div>
            ) : (
              <div className="transfer-history-list">
                {transferHistory.map((item) => (
                  <div
                    key={item.id}
                    className={`transfer-history-row${
                      item.status === 'reversed_by_admin' ? ' reversed' : ''
                    }`}
                  >
                    <div className="transfer-history-meta">
                      <span className="pill">{item.matchdayName || item.matchdayId}</span>
                      <small>
                        Transfer #{item.transferNumberInGameweek} ·{' '}
                        {item.confirmedAt
                          ? new Date(item.confirmedAt).toLocaleString()
                          : 'Confirmed'}
                      </small>
                    </div>
                    <div className="transfer-history-move">
                      <span className="transfer-out-chip">
                        OUT · {item.playerOutPosition} · {item.playerOutName}{' '}
                        <small>({item.playerOutClub})</small>
                      </span>
                      <ArrowRight size={14} />
                      <span className="transfer-in-chip">
                        IN · {item.playerInPosition} · {item.playerInName}{' '}
                        <small>({item.playerInClub})</small>
                      </span>
                    </div>
                    <div className="transfer-history-cost">
                      {item.status === 'reversed_by_admin' ? (
                        <span className="status draft">Reversed by admin</span>
                      ) : item.isExtraTransfer ? (
                        <span className="hit-badge">Extra · −{item.pointsDeduction} pts</span>
                      ) : (
                        <span className="free-badge">Free transfer · 0 pts</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      ) : (
        <div className="squad-builder-layout">
          <section className="squad-main-column">
            {mode === 'transfers' && hasSavedSquad && (
              <section className="transfer-summary-panel" aria-label="Transfer allowance summary">
                <div className="transfer-summary-header">
                  <div>
                    <span className="section-kicker">TRANSFER ALLOWANCE</span>
                    <h2>{matchdayName} transfer summary</h2>
                  </div>
                  {pendingPairs.length > 0 && (
                    <button
                      type="button"
                      className="button secondary small"
                      onClick={() => {
                        setPendingPairs([]);
                        setActiveTransferOutId('');
                        setMessage('');
                      }}
                    >
                      <RotateCcw size={14} /> Reset pending
                    </button>
                  )}
                </div>

                {!transferState ? (
                  <p className="transfer-status-note">
                    Your free transfer balance is awaiting season activation by the league administrator.
                  </p>
                ) : transferState.currentMatchdayId !== matchdayId ? (
                  <p className="transfer-status-note">
                    Free transfers for {matchdayName} have not been opened yet by the administrator.
                  </p>
                ) : null}

                <div className="transfer-summary-stats">
                  <div>
                    <span>Free transfers available</span>
                    <strong>
                      {transferSummary.availableFreeTransfersBeforeBatch}/{MAX_FREE_TRANSFERS}
                    </strong>
                  </div>
                  <div>
                    <span>Transfers made this gameweek</span>
                    <strong>{transferSummary.totalTransfersInGameweek}</strong>
                  </div>
                  <div>
                    <span>Free transfers used</span>
                    <strong>{transferSummary.freeTransfersUsed}</strong>
                  </div>
                  <div>
                    <span>Extra transfers</span>
                    <strong>{transferSummary.extraTransfers}</strong>
                  </div>
                  <div>
                    <span>Points deduction</span>
                    <strong className={transferSummary.pointsDeduction > 0 ? 'points-hit' : ''}>
                      {transferSummary.pointsDeduction > 0
                        ? `-${transferSummary.pointsDeduction} points`
                        : '0 points'}
                    </strong>
                  </div>
                </div>

                {hitWarning && (
                  <div className="transfer-hit-warning" role="alert">
                    <AlertTriangle size={16} />
                    <span>{hitWarning}</span>
                  </div>
                )}
              </section>
            )}

            <div className="squad-section-heading">
              <div>
                <span className="section-kicker">
                  {mode === 'transfers' ? 'TAP A PLAYER TO REPLACE' : 'YOUR LINE-UP'}
                </span>
                <h2>
                  Starting XI{' '}
                  <span>
                    {displayedSquad.startingXI.length}/{rules.startingXI}
                  </span>
                </h2>
              </div>
              <span className="deadline-chip">
                <Clock3 size={15} />{' '}
                {rules.deadline
                  ? `Deadline ${new Date(rules.deadline).toLocaleString()}`
                  : 'Deadline not set'}
              </span>
            </div>
            <div className="formation-strip">
              <span className="formation-icon">
                <Shirt size={16} />
              </span>
              <div>
                <strong>{formationLabel}</strong>
                <small>
                  {mode === 'transfers'
                    ? 'Tap any player on the pitch or bench to pick a same-position replacement'
                    : 'Tap an empty shirt to filter players by position'}
                </small>
              </div>
              <span className="formation-help">
                {mode === 'transfers'
                  ? activeOutPlayer
                    ? `Replacing ${activeOutPlayer.name} (${activeOutPlayer.position})`
                    : 'Only confirmed replacements count as transfers'
                  : 'Tap a player to move them to the bench'}
              </span>
            </div>
            <PitchView
              squad={displayedSquad}
              players={squadPlayers}
              onSwitch={toggleStarter}
              onAdd={choosePitchSlot}
              swapPlayerId={
                mode === 'transfers'
                  ? (pendingPairs.find((p) => p.outPlayerId === activeTransferOutId)?.inPlayerId ??
                    activeTransferOutId)
                  : swapPlayerId
              }
              transferMode={mode === 'transfers' && hasSavedSquad}
              pendingInIds={mode === 'transfers' ? pendingInIds : undefined}
            />

            <section className="bench-panel">
              <div className="bench-panel-heading">
                <div>
                  <span className="section-kicker">SUBSTITUTES</span>
                  <h3>
                    Bench <span>{displayedSquad.benchPlayerIds.length}/4</span>
                  </h3>
                </div>
                <p>
                  {mode === 'transfers'
                    ? 'Tap a substitute to choose a same-position replacement.'
                    : 'Tap a substitute to bring them into your XI.'}
                </p>
              </div>
              <div className="bench-cards">
                {Array.from({ length: 4 }, (_, index) => {
                  const id = displayedSquad.benchPlayerIds[index];
                  const player = id ? playersById.get(id) : undefined;
                  if (!player)
                    return (
                      <button
                        type="button"
                        key={`bench-empty-${index}`}
                        className="bench-empty-slot"
                        onClick={chooseBenchSlot}
                        disabled={hasSavedSquad}
                      >
                        <span className="bench-empty-plus">
                          <Plus size={15} />
                        </span>
                        <span>
                          <strong>Choose substitute</strong>
                          <small>Bench slot {index + 1}</small>
                        </span>
                      </button>
                    );
                  const originalSlotId = pendingOutByInId.get(id) ?? id;
                  const isTransferSelected =
                    mode === 'transfers' && activeTransferOutId === originalSlotId;
                  const isPendingIn = mode === 'transfers' && pendingInIds.has(id);
                  return (
                    <div className="bench-slot" key={id}>
                      <button
                        type="button"
                        className={`bench-player-card${
                          swapPlayerId || isTransferSelected ? ' swap-ready' : ''
                        }${isPendingIn ? ' transfer-in-highlight' : ''}`}
                        onClick={() => toggleStarter(id)}
                        title={
                          mode === 'transfers'
                            ? `${player.name}: select to replace`
                            : `${player.name}: move to starting XI`
                        }
                      >
                        <span className="bench-order">{index + 1}</span>
                        <span className={`position-badge ${player.position.toLowerCase()}`}>
                          {player.position}
                        </span>
                        <PlayerAvatar player={player} className="bench-player-avatar" />
                        <span className="bench-player-info">
                          <strong>
                            {player.name}
                            {isPendingIn ? ' (IN)' : ''}
                          </strong>
                          <small>{player.club}</small>
                        </span>
                        <span className="bench-player-price">{player.price.toFixed(1)}</span>
                        <span className="bench-promote">
                          {mode === 'transfers' ? 'Replace' : 'Move to XI'}
                        </span>
                      </button>
                      {mode !== 'transfers' && (
                        <div className="bench-order-controls" aria-label={`Reorder ${player.name}`}>
                          <button
                            type="button"
                            disabled={index === 0}
                            aria-label={`Move ${player.name} up in bench order`}
                            onClick={() => moveBenchPlayer(id, -1)}
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            disabled={index === displayedSquad.benchPlayerIds.length - 1}
                            aria-label={`Move ${player.name} down in bench order`}
                            onClick={() => moveBenchPlayer(id, 1)}
                          >
                            <ArrowDown size={12} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </section>

          <aside className="squad-side-column">
            {mode === 'transfers' && hasSavedSquad && (
              <section className="squad-summary-card pending-transfers-card">
                <div className="summary-card-title">
                  <span className="summary-icon">
                    <ArrowLeftRight size={18} />
                  </span>
                  <div>
                    <span className="section-kicker">PENDING TRANSFERS</span>
                    <h2>
                      {pendingPairs.length}{' '}
                      {pendingPairs.length === 1 ? 'replacement' : 'replacements'}
                    </h2>
                  </div>
                </div>

                {pendingPairs.length === 0 ? (
                  <p className="picker-hint">
                    Tap any player in your squad to select a same-position replacement from the market below.
                  </p>
                ) : (
                  <div className="pending-pair-list">
                    {pendingPairs.map((pair) => {
                      const outP = playersById.get(pair.outPlayerId);
                      const inP = playersById.get(pair.inPlayerId);
                      if (!outP || !inP) return null;
                      return (
                        <div className="pending-pair-row" key={pair.outPlayerId}>
                          <div>
                            <small className="pair-out">
                              OUT: {outP.name} ({outP.price.toFixed(1)} CR)
                            </small>
                            <strong className="pair-in">
                              IN: {inP.name} ({inP.price.toFixed(1)} CR)
                            </strong>
                          </div>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Undo replacement of ${outP.name}`}
                            onClick={() => removePendingPair(pair.outPlayerId)}
                          >
                            <X size={14} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {hitWarning && (
                  <div className="squad-validation">
                    <strong>Points hit notice</strong>
                    <p>
                      <AlertTriangle size={14} /> {hitWarning}
                    </p>
                  </div>
                )}

                {transferValidation.errors.length > 0 && (
                  <div className="squad-validation">
                    <strong>Fix transfer issues</strong>
                    {transferValidation.errors.slice(0, 3).map((err) => (
                      <p key={err}>
                        <X size={14} /> {err}
                      </p>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  className="button save-squad-button"
                  disabled={
                    !windowOpen ||
                    !transfersReadyForGameweek ||
                    pendingPairs.length === 0 ||
                    !transferValidation.valid
                  }
                  onClick={openConfirmTransfersModal}
                >
                  Review &amp; confirm transfers <ArrowRight size={17} />
                </button>
                <p className="squad-lock-note">
                  <Clock3 size={14} /> Transfers lock at the gameweek deadline.
                </p>
              </section>
            )}

            <section className="player-picker">
              <div className="player-picker-header">
                <div>
                  <span className="section-kicker">PLAYER MARKET</span>
                  <h2>
                    {mode === 'transfers' && activeOutPlayer
                      ? `Replace ${activeOutPlayer.name}`
                      : 'Choose players'}
                  </h2>
                </div>
                <span className="picker-count">
                  {displayedSquad.playerIds.length}/{rules.squadSize}
                </span>
              </div>

              {mode === 'transfers' && activeOutPlayer && transferCandidateEligibility && (
                <div className="transfer-replacing-banner">
                  <div>
                    <strong>
                      {activeOutPlayer.position} · {activeOutPlayer.club} ·{' '}
                      {activeOutPlayer.price.toFixed(1)} CR
                    </strong>
                    <small>
                      Max replacement price:{' '}
                      {transferCandidateEligibility.maxAffordablePrice.toFixed(1)} CR
                    </small>
                  </div>
                  <button
                    type="button"
                    className="button secondary small"
                    onClick={() => {
                      setActiveTransferOutId('');
                      setPosition('ALL');
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}

              {!hasSavedSquad && (
                <div className="add-target-control" aria-label="Choose where to add players">
                  <span>Add to</span>
                  <button
                    type="button"
                    className={addTarget === 'startingXI' ? 'active' : ''}
                    aria-pressed={addTarget === 'startingXI'}
                    onClick={() => setAddTarget('startingXI')}
                  >
                    Starting XI{' '}
                    <small>
                      {squad.startingXI.length}/{rules.startingXI}
                    </small>
                  </button>
                  <button
                    type="button"
                    className={addTarget === 'bench' ? 'active' : ''}
                    aria-pressed={addTarget === 'bench'}
                    onClick={() => setAddTarget('bench')}
                  >
                    Bench <small>{squad.benchPlayerIds.length}/4</small>
                  </button>
                </div>
              )}

              <div className="player-picker-controls">
                <label className="player-search">
                  <Search size={17} />
                  <input
                    aria-label="Search players"
                    placeholder="Search players or clubs"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </label>
                <div
                  className="position-tabs"
                  role="tablist"
                  aria-label="Filter players by position"
                >
                  {positionFilters.map((filter) => {
                    const count =
                      filter === 'ALL'
                        ? displayedSquad.playerIds.length
                        : displayedSquad.playerIds.filter(
                            (id) => playersById.get(id)?.position === filter,
                          ).length;
                    const lockedToOutPos =
                      mode === 'transfers' &&
                      Boolean(activeOutPlayer) &&
                      filter !== activeOutPlayer?.position;
                    return (
                      <button
                        type="button"
                        key={filter}
                        role="tab"
                        disabled={lockedToOutPos}
                        aria-selected={effectivePositionFilter === filter}
                        className={effectivePositionFilter === filter ? 'active' : ''}
                        onClick={() => setPosition(filter)}
                      >
                        {filter === 'ALL' ? 'All' : filter}
                        <small>{count}</small>
                      </button>
                    );
                  })}
                </div>
              </div>

              {playersLoading ? (
                <div className="empty-player-pool">Loading the official player pool…</div>
              ) : playersError ? (
                <div className="empty-player-pool" role="status">
                  {playersError}
                </div>
              ) : squadPlayers.length === 0 ? (
                <div className="empty-player-pool">
                  <Shirt size={23} />
                  <strong>No active players are available</strong>
                  <p>
                    The squad picker will show players after the official player pool has been
                    added.
                  </p>
                </div>
              ) : (
                <div className="player-picker-list">
                  {filteredPlayers.map((player) => {
                    const selected = displayedSquad.playerIds.includes(player.id);
                    const playersFromClub = displayedSquad.playerIds.filter(
                      (id) =>
                        playersById.get(id)?.club.trim().toLowerCase() ===
                        player.club.trim().toLowerCase(),
                    ).length;
                    const clubLimitReached =
                      !selected && playersFromClub >= rules.maxPlayersPerClub;
                    const isStarter = displayedSquad.startingXI.includes(player.id);

                    let transferDisabled = false;
                    let transferButtonLabel = 'ADD';
                    if (hasSavedSquad) {
                      if (mode !== 'transfers') {
                        transferDisabled = true;
                        transferButtonLabel = selected ? (isStarter ? 'XI' : 'BENCH') : 'LOCKED';
                      } else if (!windowOpen || !transfersReadyForGameweek) {
                        transferDisabled = true;
                        transferButtonLabel = selected ? (isStarter ? 'XI' : 'BENCH') : 'LOCKED';
                      } else if (!activeOutPlayer) {
                        transferDisabled = true;
                        transferButtonLabel = selected ? (isStarter ? 'XI' : 'BENCH') : 'PICK OUT';
                      } else if (player.id === activeOutPlayer.id) {
                        transferDisabled = false;
                        transferButtonLabel = 'KEEP';
                      } else if (transferCandidateEligibility) {
                        const isOwnedElsewhere =
                          transferCandidateEligibility.ownedIdSet.has(player.id) ||
                          transferCandidateEligibility.ownedPlayers.some((owned) =>
                            samePlayerIdentity(owned, player),
                          );
                        const clubKey = player.club.trim().toLowerCase();
                        const clubCountWithoutOut =
                          transferCandidateEligibility.remainingClubCounts.get(clubKey) ?? 0;
                        const exceedsClub = clubCountWithoutOut >= rules.maxPlayersPerClub;
                        const exceedsBudget =
                          player.price > transferCandidateEligibility.maxAffordablePrice + 1e-6;
                        const wrongPosition = player.position !== activeOutPlayer.position;
                        transferDisabled =
                          isOwnedElsewhere || exceedsClub || exceedsBudget || wrongPosition;
                        transferButtonLabel = isOwnedElsewhere
                          ? 'OWNED'
                          : exceedsClub
                            ? 'CLUB MAX'
                            : exceedsBudget
                              ? 'BUDGET'
                              : 'SELECT';
                      }
                    }

                    return (
                      <div
                        key={player.id}
                        className={`market-player-row${selected ? ' selected' : ''}`}
                      >
                        <span className={`position-badge ${player.position.toLowerCase()}`}>
                          {player.position}
                        </span>
                        <PlayerAvatar player={player} className="market-player-avatar" />
                        <span className="market-player-info">
                          <strong>{player.name}</strong>
                          <small>
                            {player.club} · {playersFromClub}/{rules.maxPlayersPerClub} club limit
                          </small>
                        </span>
                        <span className="market-player-price">
                          {player.price.toFixed(1)}
                          <small> CR</small>
                        </span>
                        <button
                          type="button"
                          className={`market-add-button${selected && !hasSavedSquad ? ' remove' : ''}`}
                          disabled={hasSavedSquad ? transferDisabled : clubLimitReached}
                          onClick={() => togglePlayer(player)}
                          aria-label={
                            hasSavedSquad
                              ? `${transferButtonLabel} ${player.name}`
                              : selected
                                ? `Remove ${player.name} from squad`
                                : clubLimitReached
                                  ? `Club limit reached for ${player.club}`
                                  : `Add ${player.name} to ${
                                      addTarget === 'startingXI' ? 'starting XI' : 'bench'
                                    }`
                          }
                        >
                          {!hasSavedSquad ? (
                            selected ? (
                              <>
                                <Check size={14} />
                                <span>{isStarter ? 'XI' : 'BENCH'}</span>
                              </>
                            ) : (
                              <>
                                <Plus size={15} />
                                <span>ADD</span>
                              </>
                            )
                          ) : (
                            <span>{transferButtonLabel}</span>
                          )}
                        </button>
                      </div>
                    );
                  })}
                  {filteredPlayers.length === 0 && (
                    <div className="player-list-empty">No players match this search.</div>
                  )}
                </div>
              )}
              <p className="picker-hint">
                {hasSavedSquad
                  ? mode === 'transfers'
                    ? 'Select a squad player on the pitch or bench, then pick a same-position replacement.'
                    : 'Switch to the Transfers tab to replace players in your squad.'
                  : 'Choose a position above, then add players directly to the XI or bench.'}
              </p>
            </section>

            {mode !== 'transfers' && (
              <section className="squad-summary-card">
                <div className="summary-card-title">
                  <span className="summary-icon">
                    <Wallet size={18} />
                  </span>
                  <div>
                    <span className="section-kicker">SQUAD OVERVIEW</span>
                    <h2>Your team</h2>
                  </div>
                </div>
                <div className="squad-progress-label">
                  <span>Players selected</span>
                  <strong>
                    {squad.playerIds.length}
                    <small> / {rules.squadSize}</small>
                  </strong>
                </div>
                <div className="squad-progress">
                  <span
                    style={{
                      width: `${Math.min((squad.playerIds.length / rules.squadSize) * 100, 100)}%`,
                    }}
                  />
                </div>
                <div className="budget-breakdown">
                  <div>
                    <span>Squad value</span>
                    <strong>{usedBudget.toFixed(1)} CR</strong>
                  </div>
                  <div>
                    <span>In the bank</span>
                    <strong>{remainingBudget.toFixed(1)} CR</strong>
                  </div>
                </div>
                <div className="position-breakdown">
                  {(Object.entries(rules.positionLimits) as [Position, number][]).map(
                    ([pos, limit]) => {
                      const count = squad.playerIds.filter(
                        (id) => playersById.get(id)?.position === pos,
                      ).length;
                      return (
                        <div key={pos} className="position-count-row">
                          <span className={`position-badge ${pos.toLowerCase()}`}>{pos}</span>
                          <span>
                            {pos === 'GK'
                              ? 'Goalkeepers'
                              : pos === 'DEF'
                                ? 'Defenders'
                                : pos === 'MID'
                                  ? 'Midfielders'
                                  : 'Forwards'}
                          </span>
                          <strong>
                            {count}
                            <small> / {limit}</small>
                          </strong>
                        </div>
                      );
                    },
                  )}
                </div>
                <div className="captain-picks">
                  <label>
                    Captain <span>{rules.captainMultiplier}×</span>
                    <select
                      value={squad.captainId}
                      disabled={!windowOpen}
                      onChange={(event) => setCaptain('captainId', event.target.value)}
                    >
                      <option value="">Choose starter</option>
                      {squad.startingXI.map((id) => (
                        <option key={id} value={id}>
                          {playersById.get(id)?.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Vice-captain <span>{rules.viceCaptainMultiplier}×</span>
                    <select
                      value={squad.viceCaptainId}
                      disabled={!windowOpen}
                      onChange={(event) => setCaptain('viceCaptainId', event.target.value)}
                    >
                      <option value="">Choose starter</option>
                      {squad.startingXI.map((id) => (
                        <option key={id} value={id}>
                          {playersById.get(id)?.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {validationErrors.length > 0 && (
                  <div className="squad-validation">
                    <strong>Complete your squad</strong>
                    {validationErrors.slice(0, 3).map((error) => (
                      <p key={error}>
                        <X size={14} /> {error}
                      </p>
                    ))}
                  </div>
                )}
                <button
                  className="button save-squad-button"
                  disabled={!windowOpen || saving || validationErrors.length > 0}
                  onClick={saveSquad}
                >
                  {saving
                    ? 'Saving…'
                    : hasSavedSquad
                      ? 'Save line-up'
                      : 'Save your squad'}{' '}
                  {saving ? null : <ArrowRight size={17} />}
                </button>
                <p className="squad-lock-note">
                  <Clock3 size={14} /> Changes are allowed until the gameweek deadline.
                </p>
              </section>
            )}
          </aside>
        </div>
      )}

      {confirmModalOpen && (
        <div className="modal-backdrop">
          <div className="edit-modal preview-modal transfer-confirm-modal" role="dialog" aria-modal="true">
            <button
              type="button"
              className="modal-close"
              aria-label="Close transfer confirmation"
              disabled={confirmingTransfers}
              onClick={() => setConfirmModalOpen(false)}
            >
              <X size={18} />
            </button>
            <div className="eyebrow">CONFIRM TRANSFERS · {matchdayName.toUpperCase()}</div>
            <h3>Review your transfers</h3>
            <p>
              Once confirmed, these transfers are final and recorded for {matchdayName}.
            </p>

            <div className="transfer-confirm-pairs">
              {pendingPairs.map((pair) => {
                const outP = playersById.get(pair.outPlayerId);
                const inP = playersById.get(pair.inPlayerId);
                if (!outP || !inP) return null;
                return (
                  <div className="transfer-confirm-row" key={pair.outPlayerId}>
                    <div className="transfer-confirm-side out">
                      <span>OUT · {outP.position}</span>
                      <strong>{outP.name}</strong>
                      <small>
                        {outP.club} · {outP.price.toFixed(1)} CR
                      </small>
                    </div>
                    <ArrowRight size={16} />
                    <div className="transfer-confirm-side in">
                      <span>IN · {inP.position}</span>
                      <strong>{inP.name}</strong>
                      <small>
                        {inP.club} · {inP.price.toFixed(1)} CR
                      </small>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="preview-stats transfer-confirm-stats">
              <div>
                <span>TRANSFERS IN BATCH</span>
                <b>{pendingPairs.length}</b>
              </div>
              <div>
                <span>FREE AVAILABLE</span>
                <b>{transferSummary.availableFreeTransfersBeforeBatch}</b>
              </div>
              <div>
                <span>EXTRA TRANSFERS</span>
                <b>{transferSummary.batchExtraTransfers}</b>
              </div>
              <div>
                <span>POINTS DEDUCTION</span>
                <b>
                  {transferSummary.batchPointsDeduction > 0
                    ? `−${transferSummary.batchPointsDeduction} pts`
                    : '0 pts'}
                </b>
              </div>
            </div>

            {confirmedTransfersInGw > 0 && (
              <p className="transfer-cumulative-note">
                Cumulative gameweek total after confirmation:{' '}
                <b>{transferSummary.totalTransfersInGameweek}</b> transfer(s) ·{' '}
                <b>−{transferSummary.pointsDeduction}</b> pts total deduction.
              </p>
            )}

            {hitWarning && (
              <div className="transfer-hit-warning" role="alert">
                <AlertTriangle size={16} />
                <span>{hitWarning}</span>
              </div>
            )}

            <div className="modal-actions">
              <button
                type="button"
                className="button secondary"
                disabled={confirmingTransfers}
                onClick={() => setConfirmModalOpen(false)}
              >
                Back
              </button>
              <button
                type="button"
                className="button"
                disabled={confirmingTransfers}
                onClick={() => void handleConfirmTransfers()}
              >
                {confirmingTransfers ? 'Confirming…' : 'Confirm transfers'}{' '}
                {confirmingTransfers ? null : <Check size={15} />}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
