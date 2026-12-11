import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  CalendarDays,
  Check,
  Clock3,
  Eye,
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
import { scoreSquad, validateSquad } from '../lib/validation';
import { snapshotRules, normalizeSeasonRules } from '../lib/seasonConfig';
import { usePlayerPool } from '../hooks/usePlayerPool';
import { PitchView } from '../components/squad/PitchView';
import { ReadOnlySquadPitch } from '../components/squad/ReadOnlySquadPitch';
import { PlayerAvatar } from '../components/PlayerAvatar';
import { emptySquad } from '../app/model';
import { FixturesSection } from '../components/FixturesSection';
import {
  applyTransferPairsToSquad,
  calculateTransferSummary,
  formatTransferHitWarning,
  isTransferWindowOpen,
  MAX_FREE_TRANSFERS,
  resolveEffectiveTransferBalance,
  validateTransferBatch,
} from '../lib/transfers';
import { confirmTransferBatch, saveSquadOrLineup } from '../lib/transferService';
import { samePlayerIdentity } from '../lib/playerIdentity';
import { selectUpcomingMatchday } from '../lib/gameweeks';
import { loadPublishedMatchdayScores } from '../lib/catalogBundles';
import { getCachedOrFetch } from '../lib/clientCache';
import {
  invalidateSquadCache,
  loadAllMatchdaysCached,
  loadSeasonConfigCached,
} from '../lib/seasonCache';

const SQUAD_USER_CACHE_TTL_MS = 5 * 60 * 1000;

type DeadlineBannerInfo = {
  state: 'open' | 'soon' | 'urgent' | 'closed' | 'unset';
  kicker: string;
  formattedDate: string;
  countdownLabel: string;
  countdownValue: string;
};

function formatShortDeadline(deadline: Date): string {
  return deadline.toLocaleString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

function getDeadlineBannerInfo(
  deadline: Date | null,
  nowMs: number,
  windowOpen: boolean,
): DeadlineBannerInfo {
  if (!deadline) {
    return {
      state: 'unset',
      kicker: 'TRANSFER DEADLINE',
      formattedDate: 'Schedule pending confirmation',
      countdownLabel: 'STATUS',
      countdownValue: windowOpen ? 'Open' : 'Locked',
    };
  }
  const formattedDate = formatShortDeadline(deadline);
  const remainingMs = deadline.getTime() - nowMs;
  if (!windowOpen || remainingMs <= 0) {
    return {
      state: 'closed',
      kicker: 'DEADLINE PASSED',
      formattedDate,
      countdownLabel: 'WINDOW',
      countdownValue: 'Locked',
    };
  }
  const totalMinutes = Math.max(1, Math.floor(remainingMs / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  const countdownValue =
    days > 0
      ? `${days}d ${hours}h ${minutes}m`
      : hours > 0
        ? `${hours}h ${minutes}m`
        : `${minutes}m left`;

  if (remainingMs <= 3 * 3600_000) {
    return {
      state: 'urgent',
      kicker: 'CLOSES SOON — LOCK TEAM NOW',
      formattedDate,
      countdownLabel: 'TIME LEFT',
      countdownValue,
    };
  }
  if (remainingMs <= 24 * 3600_000) {
    return {
      state: 'soon',
      kicker: 'DEADLINE APPROACHING',
      formattedDate,
      countdownLabel: 'CLOSES IN',
      countdownValue,
    };
  }
  return {
    state: 'open',
    kicker: 'NEXT DEADLINE',
    formattedDate,
    countdownLabel: 'CLOSES IN',
    countdownValue,
  };
}

const positionFilters = ['ALL', 'GK', 'DEF', 'MID', 'FWD'] as const;
type PositionFilter = (typeof positionFilters)[number];
type AddTarget = 'startingXI' | 'bench';
type SquadMode = 'current' | 'lineup' | 'transfers' | 'history' | 'fixtures';
type PendingLeaveTarget =
  | { type: 'tab'; mode: SquadMode }
  | { type: 'route'; to: string };

function squadsMatch(a: Squad, b: Squad) {
  return (
    a.captainId === b.captainId &&
    a.viceCaptainId === b.viceCaptainId &&
    a.playerIds.length === b.playerIds.length &&
    a.playerIds.every((id, index) => id === b.playerIds[index]) &&
    a.startingXI.length === b.startingXI.length &&
    a.startingXI.every((id, index) => id === b.startingXI[index]) &&
    a.benchPlayerIds.length === b.benchPlayerIds.length &&
    a.benchPlayerIds.every((id, index) => id === b.benchPlayerIds[index])
  );
}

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
  const navigate = useNavigate();
  const location = useLocation();
  const { players: squadPlayers, loading: playersLoading, error: playersError } = usePlayerPool();
  const [rules, setRules] = useState<Rules>(DEFAULT_RULES);
  const [matchdayName, setMatchdayName] = useState('Select a matchday');
  const [matchdayId, setMatchdayId] = useState('');
  const [matchdayNumber, setMatchdayNumber] = useState(0);
  const [matchdayStatus, setMatchdayStatus] = useState('draft');
  const [matchdayDeadline, setMatchdayDeadline] = useState<Date | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [sessionUsername, setSessionUsername] = useState('');
  const [hasSavedSquad, setHasSavedSquad] = useState(false);
  const [savedSquad, setSavedSquad] = useState<Squad>(emptySquad);
  const [squad, setSquad] = useState<Squad>(emptySquad);
  const [mode, setMode] = useState<SquadMode>('lineup');
  const [pendingLeaveTarget, setPendingLeaveTarget] = useState<PendingLeaveTarget | null>(null);
  const marketRef = useRef<HTMLElement | null>(null);

  const [currentGwName, setCurrentGwName] = useState('');
  const [currentGwStatus, setCurrentGwStatus] = useState('');
  const [currentGwClosed, setCurrentGwClosed] = useState(false);
  const [currentGwSquad, setCurrentGwSquad] = useState<Squad | null>(null);
  const [currentGwPointsByPlayer, setCurrentGwPointsByPlayer] = useState<Record<string, number> | undefined>(undefined);
  const [currentGwTotalPoints, setCurrentGwTotalPoints] = useState<number | null>(null);
  const [currentGwDeduction, setCurrentGwDeduction] = useState(0);
  const [currentGwScoreTarget, setCurrentGwScoreTarget] = useState<{
    id: string;
    status: string;
    versionTag: string;
    rulesSnapshot: unknown;
    seasonConfig: Record<string, unknown>;
    effectiveSquad: Squad;
    loaded: boolean;
  } | null>(null);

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
      const cached = await getCachedOrFetch(
        `squad:user:${uid}:transfers:${activeMdId || 'none'}`,
        SQUAD_USER_CACHE_TTL_MS,
        async () => {
          const [stateSnap, summarySnap, historySnap] = await Promise.all([
            getDoc(doc(firestore, 'managerTransferStates', uid)),
            activeMdId
              ? getDoc(doc(firestore, 'matchdays', activeMdId, 'transfers', uid))
              : Promise.resolve(null),
            getDocs(query(collection(firestore, 'transferHistory'), where('uid', '==', uid))),
          ]);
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
          return {
            transferState: stateSnap.exists() ? (stateSnap.data() as ManagerTransferState) : null,
            gwSummary:
              summarySnap && summarySnap.exists()
                ? (summarySnap.data() as GameweekTransferSummary)
                : null,
            records,
          };
        },
      );
      setTransferState(cached.transferState);
      setGwSummary(cached.gwSummary);
      setTransferHistory(cached.records);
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
        const [config, cachedMatchdays] = await Promise.all([
          loadSeasonConfigCached(firestore),
          loadAllMatchdaysCached(firestore),
        ]);
        if (!active) return;

        setRules({ ...normalizeSeasonRules(config), deadline: '' });

        const configuredMatchdayId =
          typeof config.currentMatchdayId === 'string' && config.currentMatchdayId
            ? config.currentMatchdayId
            : undefined;
        const candidates = cachedMatchdays.map((item) => ({
          id: item.id,
          number: item.number,
          status: item.status,
          deadlineMs: item.deadlineMs,
          startAtMs: item.startAtMs,
          endAtMs: item.endAtMs,
          autoGenerated: item.autoGenerated,
          freeTransfersGranted: item.freeTransfersGranted,
          doc: item,
        }));
        const selectedCandidate = selectUpcomingMatchday(candidates, configuredMatchdayId);
        const selectedMatchday = selectedCandidate?.doc;

        let activeMdId = '';
        if (selectedMatchday) {
          activeMdId = selectedMatchday.id;
          setMatchdayId(selectedMatchday.id);
          setMatchdayNumber(selectedMatchday.number);
          setMatchdayName(selectedMatchday.name);
          setMatchdayStatus(selectedMatchday.status);
          const deadlineDate =
            selectedMatchday.deadlineMs !== null ? new Date(selectedMatchday.deadlineMs) : null;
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
          const startedOrPublished = [...candidates]
            .filter(
              (c) =>
                c.status === 'published' ||
                (c.deadlineMs !== null && c.deadlineMs <= Date.now()),
            )
            .sort((a, b) => b.number - a.number);
          const currentCandidate =
            startedOrPublished.find((c) => c.autoGenerated || c.status === 'published') ??
            startedOrPublished[0];

          const workspace = await getCachedOrFetch(
            `squad:user:${user.uid}:workspace:${activeMdId || 'none'}:${currentCandidate?.id || 'none'}`,
            SQUAD_USER_CACHE_TTL_MS,
            async () => {
              const [userSnap, squadSnap] = await Promise.all([
                getDoc(doc(firestore, 'users', user.uid)),
                getDoc(doc(firestore, 'squads', user.uid)),
              ]);
              const loadedSavedSquad = squadSnap.exists() ? (squadSnap.data() as Squad) : null;
              let resolvedSnapshot: Squad | null = null;
              if (currentCandidate && loadedSavedSquad) {
                const minNumber =
                  typeof loadedSavedSquad.initialMatchdayNumber === 'number'
                    ? loadedSavedSquad.initialMatchdayNumber
                    : 0;
                const snapshotCandidates = startedOrPublished.filter(
                  (c) => c.number <= currentCandidate.number && c.number >= minNumber,
                );
                for (const sc of snapshotCandidates) {
                  const snap = await getDoc(
                    doc(firestore, 'matchdays', sc.id, 'squads', user.uid),
                  );
                  if (snap.exists() && Array.isArray(snap.data().playerIds)) {
                    resolvedSnapshot = snap.data() as Squad;
                    break;
                  }
                }
              }
              return {
                username: userSnap.exists() ? String(userSnap.data().username ?? '') : '',
                loadedSavedSquad,
                resolvedSnapshot,
              };
            },
          );
          if (!active) return;
          if (workspace.username) {
            setSessionUsername(workspace.username);
          }
          const loadedSavedSquad = workspace.loadedSavedSquad;
          if (loadedSavedSquad) {
            setSavedSquad(loadedSavedSquad);
            setSquad(loadedSavedSquad);
            setHasSavedSquad(true);
          }

          if (currentCandidate && loadedSavedSquad) {
            const cData = currentCandidate.doc;
            setCurrentGwName(cData.name || currentCandidate.id);
            setCurrentGwStatus(currentCandidate.status);
            setCurrentGwClosed(true);

            const effectiveCurrentSquad = workspace.resolvedSnapshot ?? loadedSavedSquad;
            setCurrentGwSquad(effectiveCurrentSquad);
            setCurrentGwScoreTarget({
              id: currentCandidate.id,
              status: currentCandidate.status,
              versionTag: cData.versionTag,
              rulesSnapshot: cData.rulesSnapshot,
              seasonConfig: config,
              effectiveSquad: effectiveCurrentSquad,
              loaded: false,
            });
          } else if (loadedSavedSquad) {
            setCurrentGwName(
              selectedMatchday ? selectedMatchday.name : 'Current squad',
            );
            setCurrentGwStatus('draft');
            setCurrentGwClosed(false);
            setCurrentGwSquad(loadedSavedSquad);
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

  useEffect(() => {
    if (!db || mode !== 'current' || !currentGwScoreTarget || currentGwScoreTarget.loaded) return;
    const user = auth?.currentUser;
    if (!user) return;
    const firestore = db;
    let active = true;

    async function loadCurrentGwDetails() {
      if (!currentGwScoreTarget || !user) return;
      try {
        const readGwDeduction = () =>
          getCachedOrFetch(
            `squad:user:${user.uid}:gw-deduction:${currentGwScoreTarget.id}`,
            SQUAD_USER_CACHE_TTL_MS,
            async () => {
              const transferSnap = await getDoc(
                doc(firestore, 'matchdays', currentGwScoreTarget.id, 'transfers', user.uid),
              );
              return transferSnap.exists() ? Number(transferSnap.data().pointsDeduction ?? 0) : 0;
            },
          );
        if (currentGwScoreTarget.status === 'published') {
          const [scoresById, deduction] = await Promise.all([
            loadPublishedMatchdayScores(
              firestore,
              currentGwScoreTarget.id,
              currentGwScoreTarget.versionTag,
            ),
            readGwDeduction(),
          ]);
          if (!active) return;
          const ptsMap: Record<string, number> = {};
          const playedMap: Record<string, boolean> = {};
          const posMap: Record<string, Position> = {};
          for (const [id, entry] of Object.entries(scoresById)) {
            ptsMap[id] = entry.points;
            playedMap[id] = entry.played;
            if (entry.position) posMap[id] = entry.position;
          }
          const gwRules = snapshotRules(
            currentGwScoreTarget.rulesSnapshot,
            normalizeSeasonRules(currentGwScoreTarget.seasonConfig),
          );
          const eff = currentGwScoreTarget.effectiveSquad;
          const canUsePos = eff.playerIds.every((id) => posMap[id]);
          const scored = scoreSquad(
            eff,
            ptsMap,
            playedMap,
            gwRules.captainMultiplier,
            gwRules.viceCaptainMultiplier,
            canUsePos ? posMap : undefined,
            gwRules.automaticSubstitutions,
          );
          setCurrentGwPointsByPlayer(ptsMap);
          setCurrentGwDeduction(deduction);
          setCurrentGwTotalPoints(scored.totalPoints - deduction);
        } else {
          setCurrentGwPointsByPlayer(undefined);
          setCurrentGwTotalPoints(null);
          const deduction = await readGwDeduction();
          if (active) {
            setCurrentGwDeduction(deduction);
          }
        }
        if (active) {
          setCurrentGwScoreTarget((prev) => (prev ? { ...prev, loaded: true } : prev));
        }
      } catch (err) {
        console.error('Could not load current gameweek scores', err);
      }
    }

    void loadCurrentGwDetails();
    return () => {
      active = false;
    };
  }, [currentGwScoreTarget, mode]);

  const playersById = useMemo(
    () => new Map(squadPlayers.map((player) => [player.id, player])),
    [squadPlayers],
  );

  useEffect(() => {
    if (!matchdayDeadline || matchdayStatus !== 'draft') return;
    if (matchdayDeadline.getTime() <= Date.now()) {
      setNowMs(Date.now());
      return;
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 10000);
    return () => {
      window.clearInterval(timer);
    };
  }, [matchdayDeadline, matchdayStatus]);

  const windowOpen = useMemo(
    () =>
      Boolean(matchdayId) &&
      isTransferWindowOpen({ status: matchdayStatus, deadline: matchdayDeadline }, new Date(nowMs)),
    [matchdayId, matchdayStatus, matchdayDeadline, nowMs],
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

  const effectiveBalance = useMemo(
    () =>
      resolveEffectiveTransferBalance({
        transferState,
        gwSummary,
        targetMatchdayId: matchdayId,
        targetMatchdayNumber: matchdayNumber,
      }),
    [transferState, gwSummary, matchdayId, matchdayNumber],
  );

  const transfersReadyForGameweek = Boolean(hasSavedSquad && effectiveBalance.ready);
  const openingFreeTransfers = effectiveBalance.openingFreeTransfers;
  const confirmedTransfersInGw = effectiveBalance.confirmedTransfersInGw;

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

  const deadlineDisplay = useMemo(
    () => getDeadlineBannerInfo(matchdayDeadline, nowMs, windowOpen),
    [matchdayDeadline, nowMs, windowOpen],
  );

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

  const baselineSquad = hasSavedSquad ? savedSquad : emptySquad;
  const hasUnsavedLineupChanges = !squadsMatch(squad, baselineSquad);
  const hasUnsavedTransfers = pendingPairs.length > 0;
  const hasUnsavedChanges = hasUnsavedLineupChanges || hasUnsavedTransfers;

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [hasUnsavedChanges]);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const handleDocumentClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      let targetUrl: URL;
      try {
        targetUrl = new URL(anchor.href, window.location.origin);
      } catch {
        return;
      }
      if (targetUrl.origin !== window.location.origin) return;
      const nextPath = `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`;
      const currentPath = `${location.pathname}${location.search}${location.hash}`;
      if (nextPath === currentPath) return;

      event.preventDefault();
      event.stopPropagation();
      setPendingLeaveTarget({ type: 'route', to: nextPath });
    };
    document.addEventListener('click', handleDocumentClick, true);
    return () => {
      document.removeEventListener('click', handleDocumentClick, true);
    };
  }, [hasUnsavedChanges, location.pathname, location.search, location.hash]);

  function applyLeaveTarget(target: PendingLeaveTarget) {
    setMessage('');
    setSwapPlayerId('');
    setActiveTransferOutId('');
    setPendingLeaveTarget(null);
    if (target.type === 'tab') {
      setMode(target.mode);
    } else {
      navigate(target.to);
    }
  }

  function switchMode(nextMode: SquadMode) {
    if (nextMode === mode) return;
    if (
      (mode === 'lineup' && hasUnsavedLineupChanges) ||
      (mode === 'transfers' && hasUnsavedTransfers)
    ) {
      setPendingLeaveTarget({ type: 'tab', mode: nextMode });
      return;
    }
    setMessage('');
    setSwapPlayerId('');
    setActiveTransferOutId('');
    setMode(nextMode);
  }

  function togglePlayer(player: Player) {
    setMessage('');
    if (!windowOpen) {
      setMessage('The gameweek deadline has passed. Squad changes and transfers are locked.');
      return;
    }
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
    if (typeof window !== 'undefined' && window.innerWidth <= 1060 && marketRef.current) {
      window.setTimeout(() => {
        marketRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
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
    if (!windowOpen) {
      setMessage('The gameweek deadline has passed. Your team is locked until the next gameweek opens.');
      return;
    }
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
    if (!windowOpen) return;
    setSquad((previous) => ({ ...previous, [field]: value }));
  }

  function moveBenchPlayer(playerId: string, offset: -1 | 1) {
    if (!windowOpen) return;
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

  async function saveSquad(): Promise<boolean> {
    const errors = validateSquad(squad, squadPlayers, rules);
    if (errors.length) {
      setMessage(errors[0]);
      return false;
    }
    if (!db || !auth?.currentUser) {
      setMessage('Connect Firebase before saving your squad.');
      return false;
    }
    if (!matchdayId || !windowOpen) {
      setMessage('The gameweek deadline has passed. Squad changes are locked.');
      return false;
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
      invalidateSquadCache(auth.currentUser.uid);
      await loadTransferData(auth.currentUser.uid, matchdayId);
      setMessage(
        result.isInitialCreation
          ? 'Your initial squad is saved with 1 free transfer available.'
          : 'Your line-up is saved. Changing starters, bench order, or captains does not use transfers.',
      );
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unable to save your squad.';
      setMessage(detail);
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveAndContinue() {
    if (!pendingLeaveTarget) return;
    const saved = await saveSquad();
    if (saved) {
      applyLeaveTarget(pendingLeaveTarget);
    }
  }

  function handleDiscardAndContinue() {
    if (!pendingLeaveTarget) return;
    if (hasUnsavedLineupChanges) {
      setSquad(hasSavedSquad ? savedSquad : emptySquad);
    }
    if (hasUnsavedTransfers) {
      setPendingPairs([]);
    }
    applyLeaveTarget(pendingLeaveTarget);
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
      invalidateSquadCache(auth.currentUser.uid);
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
            {mode === 'current'
              ? `CURRENT GAMEWEEK · ${(currentGwName || matchdayName).toUpperCase()}`
              : mode === 'fixtures'
                ? 'ISL SCHEDULE'
                : `UPCOMING GAMEWEEK · ${matchdayName.toUpperCase()}`}
          </div>
          <h1>
            {mode === 'current'
              ? 'Current squad'
              : mode === 'transfers'
                ? 'Transfers'
                : mode === 'history'
                  ? 'Transfer history'
                  : mode === 'fixtures'
                    ? 'Gameweek fixtures'
                    : 'Pick team'}
          </h1>
          <p>
            {mode === 'current'
              ? 'Read-only view of your locked squad for the current gameweek.'
              : mode === 'transfers'
                ? 'Replace players in your squad before the gameweek deadline.'
                : mode === 'history'
                  ? 'Review your confirmed transfers and points deductions.'
                  : mode === 'fixtures'
                    ? 'Upcoming and completed Indian Super League fixtures.'
                    : hasSavedSquad
                      ? 'Set your starting XI, bench order, and captains for the upcoming gameweek.'
                      : 'Build your 15-player squad, starting XI, and captains.'}
          </p>
        </div>
        <div className="squad-header-budget">
          <span>{mode === 'current' && currentGwTotalPoints !== null ? 'GW NET POINTS' : 'IN THE BANK'}</span>
          <strong>
            {mode === 'current' && currentGwTotalPoints !== null ? (
              <>
                {currentGwTotalPoints} <small>PTS</small>
              </>
            ) : (
              <>
                {remainingBudget.toFixed(1)} <small>CR</small>
              </>
            )}
          </strong>
          <span>
            {mode === 'current' && currentGwTotalPoints !== null
              ? currentGwDeduction > 0
                ? `Includes −${currentGwDeduction} transfer hit`
                : `${currentGwName} published score`
              : `${displayedCost} / ${rules.startingBudget.toFixed(1)} CR used`}
          </span>
        </div>
      </header>

      <div className="squad-mode-tabs" role="tablist" aria-label="Squad management sections">
        {hasSavedSquad && (
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'current'}
            className={mode === 'current' ? 'active' : ''}
            onClick={() => switchMode('current')}
          >
            <Eye size={15} /> Current GW
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'lineup'}
          className={mode === 'lineup' ? 'active' : ''}
          onClick={() => switchMode('lineup')}
        >
          <Shirt size={15} /> Pick team
          {hasUnsavedLineupChanges && <span className="tab-badge">Unsaved</span>}
        </button>
        {hasSavedSquad && (
          <>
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
              <History size={15} /> History
              {transferHistory.length > 0 && (
                <span className="tab-badge">{transferHistory.length}</span>
              )}
            </button>
          </>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'fixtures'}
          className={mode === 'fixtures' ? 'active' : ''}
          onClick={() => switchMode('fixtures')}
        >
          <CalendarDays size={15} /> Fixtures
        </button>
      </div>

      {mode === 'current' && hasSavedSquad && currentGwName && currentGwClosed && (
        <div className="squad-lock-banner" role="status">
          <Lock size={16} />
          <span>
            <strong>{currentGwName} transfer window is closed.</strong>{' '}
            {currentGwStatus === 'published'
              ? 'This gameweek has been published.'
              : 'The gameweek deadline has passed.'}{' '}
            Your confirmed squad snapshot and transfer history for {currentGwName} are locked. Use{' '}
            <b>Pick team</b> or <b>Transfers</b> for {matchdayName}.
          </span>
        </div>
      )}

      {!windowOpen && matchdayId && (mode === 'lineup' || mode === 'transfers') && (
        <div className="squad-lock-banner" role="status">
          <Lock size={16} />
          <span>
            <strong>No upcoming transfer window is open right now.</strong>{' '}
            Your confirmed squad snapshot and transfer history remain preserved until the next
            gameweek schedule opens.
          </span>
        </div>
      )}

      {windowOpen && matchdayId && (mode === 'lineup' || mode === 'transfers') && (
        <div className={`deadline-banner is-${deadlineDisplay.state}`} role="status">
          <div className="deadline-banner-left">
            <span className="deadline-banner-icon" aria-hidden="true">
              <Clock3 size={18} />
            </span>
            <div>
              <div className="deadline-banner-kicker">
                {matchdayName.toUpperCase()} · {deadlineDisplay.kicker}
              </div>
              <div className="deadline-banner-date">{deadlineDisplay.formattedDate}</div>
            </div>
          </div>
          <div className="deadline-banner-countdown">
            <span>{deadlineDisplay.countdownLabel}</span>
            <strong>{deadlineDisplay.countdownValue}</strong>
          </div>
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

      {mode === 'fixtures' ? (
        <FixturesSection className="squad-fixtures" />
      ) : mode === 'current' && hasSavedSquad ? (
        <div className="squad-builder-layout">
          <section className="squad-main-column">
            <div className="squad-section-heading">
              <div>
                <span className="section-kicker">
                  {currentGwStatus === 'published' ? 'FINAL GAMEWEEK SQUAD' : 'LOCKED GAMEWEEK SQUAD'}
                </span>
                <h2>
                  {currentGwName || 'Current gameweek'}{' '}
                  <span>{(currentGwSquad ?? savedSquad).startingXI.length}/{rules.startingXI}</span>
                </h2>
              </div>
              <span className="deadline-chip">
                <Lock size={14} /> Read-only view
              </span>
            </div>
            <ReadOnlySquadPitch
              squad={currentGwSquad ?? savedSquad}
              players={squadPlayers}
              pointsByPlayerId={currentGwPointsByPlayer}
            />
          </section>
          <aside className="squad-side-column">
            <section className="squad-summary-card">
              <div className="summary-card-title">
                <span className="summary-icon">
                  <Eye size={18} />
                </span>
                <div>
                  <span className="section-kicker">GAMEWEEK SUMMARY</span>
                  <h2>{currentGwName || 'Current squad'}</h2>
                </div>
              </div>
              <div className="budget-breakdown" style={{ marginTop: 14 }}>
                <div>
                  <span>Status</span>
                  <strong>{currentGwStatus === 'published' ? 'Published' : 'Active / Locked'}</strong>
                </div>
                <div>
                  <span>{currentGwTotalPoints !== null ? 'Net points' : 'Transfer hit'}</span>
                  <strong>
                    {currentGwTotalPoints !== null
                      ? `${currentGwTotalPoints} pts`
                      : currentGwDeduction > 0
                        ? `−${currentGwDeduction} pts`
                        : '0 pts'}
                  </strong>
                </div>
              </div>
              <div className="position-breakdown">
                <div className="position-count-row">
                  <span className="position-badge mid">C</span>
                  <span>Captain (2×)</span>
                  <strong>{playersById.get((currentGwSquad ?? savedSquad).captainId)?.name ?? '—'}</strong>
                </div>
                <div className="position-count-row">
                  <span className="position-badge def">VC</span>
                  <span>Vice-captain</span>
                  <strong>{playersById.get((currentGwSquad ?? savedSquad).viceCaptainId)?.name ?? '—'}</strong>
                </div>
              </div>
              <button
                type="button"
                className="button save-squad-button"
                onClick={() => switchMode('lineup')}
              >
                Pick next gameweek <ArrowRight size={16} />
              </button>
              <button
                type="button"
                className="button secondary save-squad-button"
                onClick={() => switchMode('transfers')}
              >
                Make transfers <ArrowLeftRight size={16} />
              </button>
            </section>
          </aside>
        </div>
      ) : mode === 'history' && hasSavedSquad ? (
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
                <Clock3 size={14} />{' '}
                {matchdayDeadline ? formatShortDeadline(matchdayDeadline) : 'Deadline not set'}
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

            {(!hasSavedSquad || mode === 'transfers') && (
              <section className="player-picker" ref={marketRef}>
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
                  ? 'Select a squad player on the pitch or bench, then pick a same-position replacement.'
                  : 'Choose a position above, then add players directly to the XI or bench.'}
              </p>
            </section>
            )}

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
                {hasSavedSquad && (
                  <button
                    type="button"
                    className="button secondary save-squad-button"
                    onClick={() => switchMode('transfers')}
                  >
                    Make transfers <ArrowLeftRight size={16} />
                  </button>
                )}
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
      {pendingLeaveTarget && (
        <div className="modal-backdrop">
          <div className="edit-modal preview-modal" role="dialog" aria-modal="true">
            <button
              type="button"
              className="modal-close"
              aria-label="Stay on page"
              disabled={saving}
              onClick={() => setPendingLeaveTarget(null)}
            >
              <X size={18} />
            </button>
            <div className="eyebrow">UNSAVED CHANGES</div>
            <h3>
              {hasUnsavedTransfers && mode === 'transfers'
                ? 'Unconfirmed transfers'
                : 'Save your team before leaving?'}
            </h3>
            <p>
              {hasUnsavedTransfers && mode === 'transfers'
                ? `You have ${pendingPairs.length} pending replacement(s) that have not been confirmed yet.`
                : `You have unsaved changes to your ${
                    hasSavedSquad ? 'starting XI, bench order, or captains' : 'squad'
                  }. Save them before leaving?`}
            </p>
            {hasUnsavedLineupChanges && validationErrors.length > 0 && (
              <div className="squad-validation">
                <strong>Cannot save yet</strong>
                <p>
                  <X size={14} /> {validationErrors[0]}
                </p>
              </div>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary"
                disabled={saving}
                onClick={() => setPendingLeaveTarget(null)}
              >
                Keep editing
              </button>
              <button
                type="button"
                className="button secondary"
                disabled={saving}
                onClick={handleDiscardAndContinue}
              >
                Discard changes
              </button>
              {hasUnsavedTransfers && mode === 'transfers' ? (
                <button
                  type="button"
                  className="button"
                  disabled={!transferValidation.valid || !windowOpen}
                  onClick={() => {
                    setPendingLeaveTarget(null);
                    openConfirmTransfersModal();
                  }}
                >
                  Review &amp; confirm <ArrowRight size={15} />
                </button>
              ) : (
                <button
                  type="button"
                  className="button"
                  disabled={saving || !windowOpen || validationErrors.length > 0}
                  onClick={() => void handleSaveAndContinue()}
                >
                  {saving ? 'Saving…' : 'Save & continue'} <Check size={15} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
