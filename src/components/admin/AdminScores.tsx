import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Search, X } from 'lucide-react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query as fsQuery,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../../firebase';
import { PlayerAvatar } from '../PlayerAvatar';
import { type Player } from '../../types';
import type { MatchdayRow } from '../../app/admin-types';
import { canEditGameweekScores, type GameweekPlayerScore } from '../../lib/footballScoring';
import { selectAdminScoringMatchday } from '../../lib/gameweeks';
import { FixtureStatsPanel, type GameweekMatchProgress } from './FixtureStatsPanel';
import { normalizeFootballScoring, normalizeSeasonRules } from '../../lib/seasonConfig';
import {
  clearPublishedScoresSummaryBundle,
  rebuildAllCatalogBundlesAdmin,
  writePublishedScoresSummaryBundle,
  type CompactPublishedScore,
} from '../../lib/catalogBundles';
import {
  grantGameweekFreeTransfersAdmin,
  syncGameweekSquadSnapshotsAdmin,
  updateMatchdayDeadlineAdmin,
} from '../../lib/transferService';
import { MAX_FREE_TRANSFERS } from '../../lib/transfers';

function toLocalDateTimeInput(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatBreakdownEntries(score?: GameweekPlayerScore): string {
  if (!score) return 'Calculated from match CSV';
  const parts = Object.entries(score.breakdown)
    .filter(([key, points]) => key !== 'total' && key !== 'defensiveActions' && points !== 0)
    .map(([key, points]) => `${key} ${points > 0 ? '+' : ''}${points}`);
  return parts.length ? parts.join(' · ') : score.played ? 'Played (0 net events)' : 'Did not play';
}

export function AdminScores({
  matchdays,
  playersList,
  setMatchdays,
  setNotice,
}: {
  matchdays: MatchdayRow[];
  playersList: Player[];
  setMatchdays: (m: MatchdayRow[]) => void;
  setNotice: (s: string) => void;
}) {
  const [md, setMd] = useState('');
  const [query, setQuery] = useState('');
  const [filterPosition, setFilterPosition] = useState('ALL');
  const [filterClub, setFilterClub] = useState('ALL');
  const [onlyPlayed, setOnlyPlayed] = useState(true);
  const [draftScores, setDraftScores] = useState<
    Record<string, { points: number; played: boolean }>
  >({});
  const [calculatedScores, setCalculatedScores] = useState<Record<string, GameweekPlayerScore>>({});
  const [matchProgress, setMatchProgress] = useState<GameweekMatchProgress>({
    importedMatches: 0,
    totalMatches: 0,
  });
  const [preview, setPreview] = useState(false);
  const [grantingTransfers, setGrantingTransfers] = useState(false);
  const [deadlineInput, setDeadlineInput] = useState('');
  const [savingDeadline, setSavingDeadline] = useState(false);
  const [excludedManagersCount, setExcludedManagersCount] = useState(0);
  const [syncingManagers, setSyncingManagers] = useState(false);
  const [rebuildingBundles, setRebuildingBundles] = useState(false);
  const activePlayers = useMemo(
    () => playersList.filter((player) => player.active),
    [playersList],
  );

  useEffect(() => {
    if (matchdays.some((matchday) => matchday.id === md)) return;
    if (!matchdays.length) {
      setMd('');
      return;
    }
    const candidates = matchdays.map((m) => ({
      ...m,
      deadlineMs: m.deadlineIso ? Date.parse(m.deadlineIso) : null,
      startAtMs: m.startAtIso ? Date.parse(m.startAtIso) : null,
      endAtMs: m.endAtIso ? Date.parse(m.endAtIso) : null,
    }));
    const currentScoring = selectAdminScoringMatchday(candidates);
    if (currentScoring) setMd(currentScoring.id);
  }, [matchdays, md]);

  const active = matchdays.find((m) => m.id === md);

  useEffect(() => {
    if (!db || !md) {
      setDraftScores({});
      setCalculatedScores({});
      return;
    }
    const firestore = db;
    const collectionName = active?.status === 'published' ? 'matchdays' : 'scoreDrafts';
    getDocs(collection(firestore, collectionName, md, 'scores')).then((snap) => {
      const nextDrafts: Record<string, { points: number; played: boolean }> = {};
      const nextCalculated: Record<string, GameweekPlayerScore> = {};
      snap.docs.forEach((d) => {
        const v = d.data();
        if (typeof v.points === 'number' && typeof v.played === 'boolean') {
          nextDrafts[d.id] = { points: v.points, played: v.played };
        }
        if (v.scoringVersion === 2 && v.positionAtGameweek && v.breakdown && v.fixtureBreakdowns) {
          nextCalculated[d.id] = {
            points: Number(v.points ?? 0),
            played: v.played === true,
            position: v.positionAtGameweek,
            breakdown: v.breakdown,
            fixtureBreakdowns: v.fixtureBreakdowns,
          } as GameweekPlayerScore;
        }
      });
      setDraftScores(nextDrafts);
      setCalculatedScores(nextCalculated);
    });
  }, [md, active?.status]);

  useEffect(() => {
    if (!db || !md || !active) {
      setExcludedManagersCount(0);
      return;
    }
    const firestore = db;
    let live = true;
    Promise.all([
      getDocs(fsQuery(collection(firestore, 'squads'), where('published', '==', true))),
      getDocs(collection(firestore, 'matchdays', md, 'squads')),
    ])
      .then(([squadsSnap, snapshotsSnap]) => {
        if (!live) return;
        const snapshotIds = new Set(snapshotsSnap.docs.map((d) => d.id));
        const excluded = squadsSnap.docs.filter((d) => {
          const data = d.data();
          const initialNumber =
            typeof data.initialMatchdayNumber === 'number'
              ? data.initialMatchdayNumber
              : undefined;
          return !snapshotIds.has(d.id) && initialNumber !== undefined && initialNumber > active.number;
        }).length;
        setExcludedManagersCount(excluded);
      })
      .catch(() => {
        if (live) setExcludedManagersCount(0);
      });
    return () => {
      live = false;
    };
  }, [md, active]);

  useEffect(() => {
    setDeadlineInput(toLocalDateTimeInput(active?.deadlineIso));
  }, [active?.id, active?.deadlineIso]);

  const list = useMemo(() => {
    return activePlayers
      .filter((p) => {
        if (filterPosition !== 'ALL' && p.position !== filterPosition) return false;
        if (filterClub !== 'ALL' && p.club !== filterClub) return false;
        if (onlyPlayed && !draftScores[p.id]?.played) return false;
        return p.name.toLowerCase().includes(query.toLowerCase());
      })
      .sort((a, b) => {
        const aScore = draftScores[a.id]?.points ?? -999;
        const bScore = draftScores[b.id]?.points ?? -999;
        if (aScore !== bScore) return bScore - aScore;
        return a.name.localeCompare(b.name);
      });
  }, [activePlayers, draftScores, filterClub, filterPosition, onlyPlayed, query]);

  const saveGameweekDeadline = async (nextDate: Date, reason?: string) => {
    if (!db || !auth?.currentUser || !active) {
      setNotice('An admin must be signed in to update a gameweek deadline.');
      return;
    }
    setSavingDeadline(true);
    try {
      await updateMatchdayDeadlineAdmin({
        db,
        actorUid: auth.currentUser.uid,
        matchdayId: active.id,
        deadline: nextDate,
        reason,
      });
      const iso = nextDate.toISOString();
      setMatchdays(
        matchdays.map((m) => (m.id === active.id ? { ...m, deadlineIso: iso } : m)),
      );
      setDeadlineInput(toLocalDateTimeInput(iso));
      setNotice(`Updated ${active.name} deadline to ${nextDate.toLocaleString()}.`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not update deadline.');
    } finally {
      setSavingDeadline(false);
    }
  };

  const nextDraftMatchday =
    matchdays.find(
      (m) =>
        m.status === 'draft' &&
        active &&
        m.number > active.number &&
        (!m.deadlineIso || Date.parse(m.deadlineIso) > Date.now()),
    ) ?? matchdays.find((m) => m.status === 'draft' && active && m.number > active.number);

  const openAndGrantGameweek = async (targetMatchdayId: string) => {
    if (!db || !auth?.currentUser || !targetMatchdayId) {
      setNotice('An admin must be signed in to open a gameweek and grant free transfers.');
      return;
    }
    setGrantingTransfers(true);
    try {
      const seasonSnap = await getDoc(doc(db, 'config', 'season'));
      if (!seasonSnap.exists() || seasonSnap.data().transfersInitialized !== true) {
        setNotice(
          'Initialize existing managers in Admin → Transfers & FTs before granting gameweek rollover free transfers.',
        );
        return;
      }
      const result = await grantGameweekFreeTransfersAdmin({
        db,
        actorUid: auth.currentUser.uid,
        targetMatchdayId,
        setAsCurrentMatchday: true,
      });
      setMatchdays(
        matchdays.map((m) =>
          m.id === targetMatchdayId ? { ...m, freeTransfersGranted: true } : m,
        ),
      );
      setNotice(
        result.alreadyGranted
          ? 'Free transfers were already granted for this gameweek (idempotent check prevented duplicate grant).'
          : `Opened gameweek and granted +1 free transfer (max ${MAX_FREE_TRANSFERS}) to ${result.grantedCount} manager(s).`,
      );
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not grant gameweek free transfers.');
    } finally {
      setGrantingTransfers(false);
    }
  };

  const publish = async () => {
    if (!md || !active) {
      setNotice('Select a gameweek before publishing scores.');
      return;
    }
    if (!db || !auth?.currentUser) {
      setNotice('Firebase must be configured and an admin must be signed in to publish.');
      return;
    }
    const firestore = db;
    const adminUid = auth.currentUser.uid;
    try {
      const draftSnap = await getDocs(collection(firestore, 'scoreDrafts', md, 'scores'));
      const draftDocs = draftSnap.docs.filter((d) => {
        const v = d.data();
        return typeof v.points === 'number' && typeof v.played === 'boolean';
      });
      if (!draftDocs.length) {
        setNotice('Import and submit at least one match CSV first before publishing.');
        setPreview(false);
        return;
      }
      const draftIds = new Set(draftDocs.map((d) => d.id));

      const [seasonSnapshot, scoringSnapshot, existingPublishedScores] = await Promise.all([
        getDoc(doc(firestore, 'config', 'season')),
        getDoc(doc(firestore, 'config', 'footballScoring')),
        getDocs(collection(firestore, 'matchdays', md, 'scores')),
      ]);
      const seasonRules = normalizeSeasonRules(seasonSnapshot.data() ?? {});
      const scoringRules = normalizeFootballScoring(scoringSnapshot.data() ?? {});
      const previousScores = Object.fromEntries(
        existingPublishedScores.docs.map((score) => {
          const value = score.data();
          return [
            score.id,
            {
              points: value.points,
              played: value.played,
              positionAtGameweek: value.positionAtGameweek ?? null,
              breakdown: value.breakdown ?? null,
            },
          ];
        }),
      );
      const stalePublishedDocs = existingPublishedScores.docs.filter((d) => !draftIds.has(d.id));

      type PublishOp =
        | { kind: 'set'; id: string; data: Record<string, unknown> }
        | { kind: 'delete'; id: string };
      const ops: PublishOp[] = [
        ...draftDocs.map((d) => ({
          kind: 'set' as const,
          id: d.id,
          data: d.data(),
        })),
        ...stalePublishedDocs.map((d) => ({ kind: 'delete' as const, id: d.id })),
      ];

      for (let offset = 0; offset < ops.length; offset += 400) {
        const chunk = ops.slice(offset, offset + 400);
        const batch = writeBatch(firestore);
        for (const op of chunk) {
          const ref = doc(firestore, 'matchdays', md, 'scores', op.id);
          if (op.kind === 'delete') {
            batch.delete(ref);
          } else {
            const score = op.data;
            batch.set(ref, {
              matchdayId: md,
              playerId: op.id,
              points: score.points,
              played: score.played,
              source: score.source ?? 'calculated',
              manualOverride: score.manualOverride === true,
              reviewRequired: score.reviewRequired === true,
              reviewReasons: Array.isArray(score.reviewReasons) ? score.reviewReasons : [],
              ...(Array.isArray(score.apiFootballFixtureIds)
                ? { apiFootballFixtureIds: score.apiFootballFixtureIds }
                : {}),
              ...(score.positionAtGameweek ? { positionAtGameweek: score.positionAtGameweek } : {}),
              ...(score.breakdown ? { breakdown: score.breakdown } : {}),
              ...(score.fixtureBreakdowns ? { fixtureBreakdowns: score.fixtureBreakdowns } : {}),
              ...(score.scoringVersion === 2 ? { scoringVersion: 2 } : {}),
              updatedAt: serverTimestamp(),
            });
          }
        }
        if (offset + 400 >= ops.length) {
          batch.update(doc(firestore, 'matchdays', md), {
            status: 'published',
            rulesSnapshot: seasonRules,
            footballScoringSnapshot: scoringRules,
            scoringVersion: 2,
            publishedAt: serverTimestamp(),
            lastPublishedAt: serverTimestamp(),
          });
          batch.set(doc(collection(firestore, 'matchdays', md, 'scoreAudit')), {
            action:
              active.status === 'published' || Boolean(active.published && active.published !== '—')
                ? 'published-scores-corrected'
                : 'gameweek-published',
            actorUid: adminUid,
            scoreCount: draftDocs.length,
            previousScores: existingPublishedScores.empty ? {} : previousScores,
            createdAt: serverTimestamp(),
          });
        }
        await batch.commit();
      }

      const summaryScores: Record<string, CompactPublishedScore> = {};
      draftDocs.forEach((d) => {
        const s = d.data();
        summaryScores[d.id] = {
          points: s.points,
          played: s.played,
          ...(s.positionAtGameweek ? { position: s.positionAtGameweek } : {}),
          ...(s.breakdown ? { breakdown: s.breakdown } : {}),
        };
      });
      await writePublishedScoresSummaryBundle(firestore, md, summaryScores);

      await syncGameweekSquadSnapshotsAdmin({
        db: firestore,
        actorUid: adminUid,
        matchdayId: md,
        matchdayNumber: active.number,
        includeExcludedManagers: false,
      });

      setMatchdays(
        matchdays.map((m) =>
          m.id === md
            ? {
                ...m,
                status: 'published',
                published: new Date().toLocaleDateString('en-GB', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                }),
              }
            : m,
        ),
      );
      setNotice(
        `${active.name} published! Player gameweek points and breakdowns are now live on the leaderboard and player stats.`,
      );
    } catch (e) {
      setNotice(
        e instanceof Error ? e.message : 'Publish failed. Check admin access and Firestore rules.',
      );
    }
    setPreview(false);
  };

  const unpublish = async () => {
    if (!db || !md) {
      setNotice('Connect Firebase to unpublish a gameweek.');
      return;
    }
    if (
      !window.confirm(
        `Unpublish ${active?.name ?? 'this gameweek'}? Its results will be hidden while you re-import a corrected CSV.`,
      )
    )
      return;
    try {
      const publishedScores = await getDocs(collection(db, 'matchdays', md, 'scores'));
      const previousScores = Object.fromEntries(
        publishedScores.docs.map((score) => {
          const value = score.data();
          return [score.id, { points: value.points, played: value.played }];
        }),
      );
      const batch = writeBatch(db);
      batch.update(doc(db, 'matchdays', md), {
        status: 'draft',
        unpublishedAt: serverTimestamp(),
      });
      batch.set(doc(collection(db, 'matchdays', md, 'scoreAudit')), {
        action: 'gameweek-unpublished-for-correction',
        actorUid: auth?.currentUser?.uid,
        previousScores,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      await clearPublishedScoresSummaryBundle(db, md);
      setMatchdays(matchdays.map((m) => (m.id === md ? { ...m, status: 'draft' } : m)));
      setNotice(`${active?.name} unpublished. You can now import corrected match stats and republish.`);
    } catch (e) {
      setNotice(
        e instanceof Error
          ? e.message
          : 'Unpublish failed. Check admin access and Firestore rules.',
      );
    }
  };

  const draftCount = Object.keys(draftScores).length;
  const playedCount = Object.values(draftScores).filter((s) => s.played).length;

  return (
    <>
      <div className="admin-card">
        <div className="card-heading">
          <div>
            <h3>Gameweek lifecycle &amp; publishing</h3>
            <p>
              Select a gameweek to manage its transfer deadline, export/import ChatGPT match CSVs,
              and publish final scores to leaderboards.
            </p>
          </div>
          <div className="score-header-actions">
            <button
              type="button"
              className="button secondary small"
              disabled={rebuildingBundles}
              title="Pack active players, fixtures, and published gameweek scores into single-document bundles to cut Firestore reads"
              onClick={async () => {
                if (!db) return;
                setRebuildingBundles(true);
                try {
                  const res = await rebuildAllCatalogBundlesAdmin(db, playersList);
                  setNotice(
                    `Synced 1-doc fast cache bundles (${res.playersCount} players, ${res.fixturesCount} fixtures, ${res.publishedGameweeks} published GW score summary).`,
                  );
                } catch (err) {
                  setNotice(
                    err instanceof Error ? err.message : 'Could not rebuild 1-doc cache bundles.',
                  );
                } finally {
                  setRebuildingBundles(false);
                }
              }}
            >
              {rebuildingBundles ? 'Syncing caches…' : 'Sync 1-doc caches'}
            </button>
            {active?.status === 'published' ? (
              <button className="button secondary small" onClick={unpublish}>
                Unpublish for edits
              </button>
            ) : (
              <button
                className="button small"
                onClick={() => setPreview(true)}
                disabled={!active || draftCount === 0}
              >
                Preview &amp; publish <ArrowRight size={14} />
              </button>
            )}
          </div>
        </div>

        <div className="score-controls">
          <label>
            Selected gameweek
            <select value={md} onChange={(e) => setMd(e.target.value)}>
              <option value="">Choose a gameweek</option>
              {matchdays.map((m) => (
                <option value={m.id} key={m.id}>
                  {m.name} · {m.status}
                </option>
              ))}
            </select>
          </label>
          <span className={'status ' + (active?.status ?? '')}>
            {active ? (active.status === 'published' ? 'Published' : 'Draft') : 'No gameweek'}
          </span>
          {active && active.status === 'draft' && (
            <button
              type="button"
              className="button secondary small"
              disabled={grantingTransfers}
              onClick={() => void openAndGrantGameweek(active.id)}
            >
              {grantingTransfers
                ? 'Granting…'
                : active.freeTransfersGranted
                  ? 'FT allowance granted (re-check)'
                  : 'Open GW & grant +1 FT'}
            </button>
          )}
          {active && active.status === 'published' && nextDraftMatchday && (
            <button
              type="button"
              className="button small"
              disabled={grantingTransfers}
              onClick={() => void openAndGrantGameweek(nextDraftMatchday.id)}
            >
              {grantingTransfers
                ? 'Opening…'
                : nextDraftMatchday.freeTransfersGranted
                  ? `${nextDraftMatchday.name} FTs granted`
                  : `Open ${nextDraftMatchday.name} & grant +1 FT`}
            </button>
          )}
        </div>

        {active && excludedManagersCount > 0 && (
          <div className="validation-copy" style={{ marginTop: 12 }}>
            <strong>
              {excludedManagersCount} manager squad{excludedManagersCount === 1 ? '' : 's'} currently
              start after {active.name}
            </strong>{' '}
            (because they created or saved their squad after {active.name}&apos;s deadline closed),
            so they show <b>0 pts</b> on the leaderboard for {active.name}.{' '}
            <button
              type="button"
              className="button secondary small"
              style={{ marginLeft: 8 }}
              disabled={syncingManagers}
              onClick={async () => {
                if (!db || !auth?.currentUser || !active) return;
                setSyncingManagers(true);
                try {
                  const res = await syncGameweekSquadSnapshotsAdmin({
                    db,
                    actorUid: auth.currentUser.uid,
                    matchdayId: active.id,
                    matchdayNumber: active.number,
                    includeExcludedManagers: true,
                  });
                  setExcludedManagersCount(0);
                  setNotice(
                    `Included ${res.includedManagers} manager(s) and saved ${res.backfilledSnapshots} squad snapshot(s) for ${active.name}. Leaderboard points will now update immediately.`,
                  );
                } catch (err) {
                  setNotice(
                    err instanceof Error
                      ? err.message
                      : 'Could not include excluded managers in this gameweek.',
                  );
                } finally {
                  setSyncingManagers(false);
                }
              }}
            >
              {syncingManagers
                ? 'Updating managers…'
                : `Include all ${excludedManagersCount} manager(s) in ${active.name}`}
            </button>
          </div>
        )}

        {active && active.status === 'draft' && (
          <div className="admin-transfer-controls" style={{ marginTop: 10 }}>
            <label>
              Transfer deadline (
              {active.deadlineIso && Date.parse(active.deadlineIso) <= Date.now()
                ? 'Locked'
                : 'Open'}
              )
              <input
                type="datetime-local"
                value={deadlineInput}
                onChange={(e) => setDeadlineInput(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="button secondary small"
              disabled={savingDeadline || !deadlineInput}
              onClick={() => void saveGameweekDeadline(new Date(deadlineInput))}
            >
              {savingDeadline ? 'Saving…' : 'Save deadline'}
            </button>
            {active.startAtIso && (
              <button
                type="button"
                className="button secondary small"
                disabled={savingDeadline}
                onClick={() =>
                  void saveGameweekDeadline(
                    new Date(Date.parse(active.startAtIso!) - 90 * 60 * 1000),
                    `Set ${active.name} deadline to 90 minutes before first kickoff (FPL rule).`,
                  )
                }
              >
                FPL 90m before kickoff
              </button>
            )}
          </div>
        )}
      </div>

      <FixtureStatsPanel
        matchdayId={md}
        matchdayNumber={active?.number}
        matchdayName={active?.name}
        matchdaySeason={active?.season}
        matchdayStartAtIso={active?.startAtIso}
        published={!canEditGameweekScores(active?.status ?? 'draft')}
        playersList={playersList}
        onMatchProgress={setMatchProgress}
        onCalculated={async (scores, meta) => {
          if (!db || !auth?.currentUser)
            throw new Error('An admin must be signed in to calculate scores.');
          const firestore = db;
          const adminUid = auth.currentUser.uid;
          setMatchProgress(meta);

          const isPartial = meta.totalMatches > 0 && meta.importedMatches < meta.totalMatches;
          const entriesToSave = activePlayers.filter((player) => {
            const score = scores[player.id];
            if (!score) return false;
            return isPartial ? Object.keys(score.fixtureBreakdowns).length > 0 : true;
          });
          const savedIds = new Set(entriesToSave.map((p) => p.id));

          const existingDraftsSnap = await getDocs(collection(firestore, 'scoreDrafts', md, 'scores'));
          const staleDraftIds = existingDraftsSnap.docs
            .filter((d) => !savedIds.has(d.id))
            .map((d) => d.id);

          type DraftOp =
            | { kind: 'set'; id: string; score: GameweekPlayerScore }
            | { kind: 'delete'; id: string };
          const draftOps: DraftOp[] = [
            ...entriesToSave.map((player) => ({
              kind: 'set' as const,
              id: player.id,
              score: scores[player.id]!,
            })),
            ...staleDraftIds.map((id) => ({ kind: 'delete' as const, id })),
          ];

          for (let offset = 0; offset < draftOps.length; offset += 400) {
            const chunk = draftOps.slice(offset, offset + 400);
            const batch = writeBatch(firestore);
            for (const op of chunk) {
              const ref = doc(firestore, 'scoreDrafts', md, 'scores', op.id);
              if (op.kind === 'delete') {
                batch.delete(ref);
              } else {
                const { score } = op;
                batch.set(ref, {
                  matchdayId: md,
                  playerId: op.id,
                  points: score.points,
                  played: score.played,
                  positionAtGameweek: score.position,
                  breakdown: score.breakdown,
                  fixtureBreakdowns: score.fixtureBreakdowns,
                  scoringVersion: 2,
                  source: 'calculated',
                  manualOverride: false,
                  reviewRequired: false,
                  reviewReasons: [],
                  updatedAt: serverTimestamp(),
                });
              }
            }
            if (offset + 400 >= draftOps.length) {
              batch.set(doc(collection(firestore, 'matchdays', md, 'scoreAudit')), {
                action: 'draft-gameweek-scores-calculated',
                actorUid: adminUid,
                playerCount: entriesToSave.length,
                fixtureCount: meta.importedMatches,
                createdAt: serverTimestamp(),
              });
            }
            await batch.commit();
          }

          // If this gameweek is already live/published, sync incremental CSV updates straight
          // to published scores so remaining matches update the leaderboard without unpublishing.
          if (active?.status === 'published') {
            const existingPublishedSnap = await getDocs(
              collection(firestore, 'matchdays', md, 'scores'),
            );
            const stalePublishedIds = existingPublishedSnap.docs
              .filter((d) => !savedIds.has(d.id))
              .map((d) => d.id);
            const liveOps: DraftOp[] = [
              ...entriesToSave.map((player) => ({
                kind: 'set' as const,
                id: player.id,
                score: scores[player.id]!,
              })),
              ...stalePublishedIds.map((id) => ({ kind: 'delete' as const, id })),
            ];
            for (let offset = 0; offset < liveOps.length; offset += 400) {
              const chunk = liveOps.slice(offset, offset + 400);
              const batch = writeBatch(firestore);
              for (const op of chunk) {
                const ref = doc(firestore, 'matchdays', md, 'scores', op.id);
                if (op.kind === 'delete') {
                  batch.delete(ref);
                } else {
                  const { score } = op;
                  batch.set(ref, {
                    matchdayId: md,
                    playerId: op.id,
                    points: score.points,
                    played: score.played,
                    positionAtGameweek: score.position,
                    breakdown: score.breakdown,
                    fixtureBreakdowns: score.fixtureBreakdowns,
                    scoringVersion: 2,
                    source: 'calculated',
                    manualOverride: false,
                    reviewRequired: false,
                    reviewReasons: [],
                    updatedAt: serverTimestamp(),
                  });
                }
              }
              if (offset + 400 >= liveOps.length) {
                batch.update(doc(firestore, 'matchdays', md), {
                  lastPublishedAt: serverTimestamp(),
                });
                batch.set(doc(collection(firestore, 'matchdays', md, 'scoreAudit')), {
                  action: 'live-scores-updated-from-csv',
                  actorUid: adminUid,
                  scoreCount: entriesToSave.length,
                  importedMatches: meta.importedMatches,
                  totalMatches: meta.totalMatches,
                  createdAt: serverTimestamp(),
                });
              }
              await batch.commit();
            }
            const summaryScores: Record<string, CompactPublishedScore> = {};
            for (const player of entriesToSave) {
              const s = scores[player.id]!;
              summaryScores[player.id] = {
                points: s.points,
                played: s.played,
                position: s.position,
                breakdown: s.breakdown,
              };
            }
            await writePublishedScoresSummaryBundle(firestore, md, summaryScores);
          }

          setCalculatedScores(scores);
          setDraftScores(
            Object.fromEntries(
              entriesToSave.map((player) => [
                player.id,
                {
                  points: scores[player.id]!.points,
                  played: scores[player.id]!.played,
                },
              ]),
            ),
          );
          setNotice(
            active?.status === 'published'
              ? `Updated live leaderboard scores from CSV (${meta.importedMatches}/${meta.totalMatches} matches).`
              : `Calculated ${entriesToSave.length} players from ${meta.importedMatches}/${meta.totalMatches} match(es).`,
          );
        }}
      />

      <div className="admin-card">
        <div className="card-heading">
          <div>
            <h3>
              {active?.status === 'published'
                ? 'Published gameweek player points'
                : 'Calculated gameweek player points'}
            </h3>
            <p>
              {draftCount > 0
                ? `${matchProgress.importedMatches}/${matchProgress.totalMatches} matches imported · ${playedCount} played (${draftCount} players in imported matches).`
                : 'Export a gameweek or match CSV above, have ChatGPT fill the stats, and import it to calculate points automatically.'}
            </p>
          </div>
          {active && active.status !== 'published' && draftCount > 0 && (
            <button className="button small" onClick={() => setPreview(true)}>
              Preview &amp; publish <ArrowRight size={14} />
            </button>
          )}
        </div>

        <div className="score-controls">
          <label className="searchbox">
            <Search size={15} />
            <input
              placeholder="Find a player"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <select
            aria-label="Filter by position"
            value={filterPosition}
            onChange={(e) => setFilterPosition(e.target.value)}
          >
            <option value="ALL">All positions</option>
            {['GK', 'DEF', 'MID', 'FWD'].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <select
            aria-label="Filter by club"
            value={filterClub}
            onChange={(e) => setFilterClub(e.target.value)}
          >
            <option value="ALL">All clubs</option>
            {[...new Set(activePlayers.map((p) => p.club))].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <label className="played-check">
            <input
              type="checkbox"
              checked={onlyPlayed}
              onChange={(e) => setOnlyPlayed(e.target.checked)}
            />{' '}
            Played only ({playedCount})
          </label>
        </div>

        {list.length === 0 ? (
          <p className="muted" style={{ marginTop: 12 }}>
            {draftCount === 0
              ? 'No calculated player scores for this gameweek yet. Import a completed CSV above.'
              : 'No players match the current filter.'}
          </p>
        ) : (
          <div className="scores-table readonly-scores-table">
            <div className="score-head">
              <span>PLAYER &amp; POINT BREAKDOWN</span>
              <span>CLUB</span>
              <span>POS</span>
              <span>GW PTS</span>
              <span>PLAYED</span>
            </div>
            {list.map((p) => {
              const entry = draftScores[p.id];
              const calc = calculatedScores[p.id];
              return (
                <div className="score-row" key={p.id}>
                  <b>
                    <PlayerAvatar player={p} className="tiny" />
                    <span>
                      {p.name}
                      <small className="score-breakdown">{formatBreakdownEntries(calc)}</small>
                    </span>
                  </b>
                  <span>{p.club}</span>
                  <span>{p.positionMissing ? 'Review' : p.position}</span>
                  <strong className="gw-points-pill">{entry ? entry.points : '—'}</strong>
                  <span>{entry ? (entry.played ? 'Yes' : 'No') : '—'}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {preview && (
        <div className="modal-backdrop">
          <div className="edit-modal preview-modal">
            <button className="modal-close" onClick={() => setPreview(false)}>
              <X size={18} />
            </button>
            <div className="eyebrow">PRE-PUBLISH CHECK</div>
            <h3>Publish {active?.name}?</h3>
            <p>
              {matchProgress.totalMatches > 0 && matchProgress.importedMatches < matchProgress.totalMatches
                ? `Live partial publish: ${matchProgress.importedMatches} of ${matchProgress.totalMatches} matches imported so far. You can publish these match points now and upload the remaining matches later without unpublishing.`
                : 'Publishing exposes all CSV-calculated scores to the league leaderboard, per-gameweek winners, and player season totals.'}
            </p>
            <div className="preview-stats">
              <div>
                <span>MATCHES IMPORTED</span>
                <b>
                  {matchProgress.importedMatches} / {matchProgress.totalMatches}
                </b>
              </div>
              <div>
                <span>PLAYERS SCORED SO FAR</span>
                <b>
                  {playedCount} played ({draftCount} in imported matches)
                </b>
              </div>
              <div>
                <span>REMAINING MATCHES</span>
                <b>{Math.max(0, matchProgress.totalMatches - matchProgress.importedMatches)}</b>
              </div>
            </div>
            <p className="validation-copy">
              {matchProgress.totalMatches > 0 && matchProgress.importedMatches < matchProgress.totalMatches
                ? 'Players from pending matches stay at 0 pts without premature auto-substitutions until their match CSV is uploaded.'
                : 'Captain 2× boosts, vice-captain fallback, automatic substitutions, and -4 transfer hits are computed consistently on all gameweek and overall leaderboards.'}
            </p>
            <div className="modal-actions">
              <button className="button secondary" onClick={() => setPreview(false)}>
                Cancel
              </button>
              <button className="button" onClick={publish}>
                Publish gameweek <ArrowRight size={15} />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
