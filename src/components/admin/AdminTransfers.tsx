import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { auth, db } from '../../firebase';
import type { MatchdayRow } from '../../app/admin-types';
import type {
  ManagerTransferState,
  TransferAuditRecord,
  TransferHistoryRecord,
} from '../../types';
import { MAX_FREE_TRANSFERS } from '../../lib/transfers';
import { selectUpcomingMatchday } from '../../lib/gameweeks';
import { invalidateSeasonCache } from '../../lib/seasonCache';
import {
  adminCorrectManagerTransfers,
  adminReverseTransferRecord,
  grantGameweekFreeTransfersAdmin,
  initializeSeasonTransfersAdmin,
} from '../../lib/transferService';

type ExistingManagerRow = {
  uid: string;
  username: string;
  squadSize: number;
  hasTransferState: boolean;
};

function parseTimestamp(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'toDate' in value) {
    const d = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  return '';
}

export function AdminTransfers({
  matchdays,
  setMatchdays,
  setNotice,
}: {
  matchdays: MatchdayRow[];
  setMatchdays: (rows: MatchdayRow[]) => void;
  setNotice: (message: string) => void;
}) {
  const [loading, setLoading] = useState(Boolean(db));
  const [busy, setBusy] = useState(false);
  const [transfersInitialized, setTransfersInitialized] = useState(false);
  const [currentMatchdayId, setCurrentMatchdayId] = useState('');
  const [defaultInitialFt, setDefaultInitialFt] = useState(1);
  const [initTargetMatchdayId, setInitTargetMatchdayId] = useState('');
  const [rolloverTargetMatchdayId, setRolloverTargetMatchdayId] = useState('');
  const [perManagerInitialFt, setPerManagerInitialFt] = useState<Record<string, number>>({});

  const [existingManagers, setExistingManagers] = useState<ExistingManagerRow[]>([]);
  const [managerStates, setManagerStates] = useState<ManagerTransferState[]>([]);
  const [history, setHistory] = useState<TransferHistoryRecord[]>([]);
  const [audits, setAudits] = useState<TransferAuditRecord[]>([]);
  const [filterMatchdayId, setFilterMatchdayId] = useState('ALL');
  const [filterUsername, setFilterUsername] = useState('');

  // Controlled adjustment modal
  const [adjustTarget, setAdjustTarget] = useState<ManagerTransferState | null>(null);
  const [adjustMatchdayId, setAdjustMatchdayId] = useState('');
  const [adjustOpeningFt, setAdjustOpeningFt] = useState(1);
  const [adjustTransfersMade, setAdjustTransfersMade] = useState(0);
  const [adjustReason, setAdjustReason] = useState('');

  // Controlled reversal modal
  const [reverseTarget, setReverseTarget] = useState<TransferHistoryRecord | null>(null);
  const [reverseRestorePlayer, setReverseRestorePlayer] = useState(true);
  const [reverseReason, setReverseReason] = useState('');

  const draftMatchdays = useMemo(
    () => matchdays.filter((m) => m.status === 'draft').sort((a, b) => a.number - b.number),
    [matchdays],
  );

  const loadTransferWorkspace = useCallback(async () => {
    if (!db) return;
    setLoading(true);
    try {
      const [seasonSnap, squadsSnap, statesSnap, historySnap, auditSnap] = await Promise.all([
        getDoc(doc(db, 'config', 'season')),
        getDocs(query(collection(db, 'squads'), where('published', '==', true))),
        getDocs(collection(db, 'managerTransferStates')),
        getDocs(collection(db, 'transferHistory')),
        getDocs(collection(db, 'transferAudit')),
      ]);

      const seasonData = seasonSnap.exists() ? seasonSnap.data() : {};
      setTransfersInitialized(seasonData.transfersInitialized === true);
      const configuredMd =
        typeof seasonData.currentMatchdayId === 'string' ? seasonData.currentMatchdayId : '';
      setCurrentMatchdayId(configuredMd);

      const stateDocs = statesSnap.docs.map((d) => d.data() as ManagerTransferState);
      const stateUidSet = new Set(stateDocs.map((s) => s.uid));
      setManagerStates(
        stateDocs.sort((a, b) => a.username.localeCompare(b.username)),
      );

      const managers = squadsSnap.docs
        .map((d) => {
          const v = d.data();
          return {
            uid: d.id,
            username: String(v.username ?? d.id),
            squadSize: Array.isArray(v.playerIds) ? v.playerIds.length : 0,
            hasTransferState: stateUidSet.has(d.id),
          };
        })
        .sort((a, b) => a.username.localeCompare(b.username));
      setExistingManagers(managers);

      setHistory(
        historySnap.docs
          .map((d) => {
            const v = d.data();
            return {
              ...(v as Omit<TransferHistoryRecord, 'id' | 'confirmedAt'>),
              id: d.id,
              confirmedAt: parseTimestamp(v.confirmedAt),
            };
          })
          .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt)),
      );

      setAudits(
        auditSnap.docs
          .map((d) => {
            const v = d.data();
            return {
              ...(v as Omit<TransferAuditRecord, 'id' | 'createdAt'>),
              id: d.id,
              createdAt: parseTimestamp(v.createdAt),
            };
          })
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      );
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `Could not load transfer admin data: ${error.message}`
          : 'Could not load transfer admin data.',
      );
    } finally {
      setLoading(false);
    }
  }, [setNotice]);

  useEffect(() => {
    void loadTransferWorkspace();
  }, [loadTransferWorkspace]);

  useEffect(() => {
    const candidates = matchdays.map((m) => ({
      id: m.id,
      number: m.number,
      status: m.status,
      deadlineMs: m.deadlineIso ? Date.parse(m.deadlineIso) : null,
      autoGenerated: m.autoGenerated,
    }));
    const defaultUpcoming = selectUpcomingMatchday(candidates, currentMatchdayId || undefined);
    if (defaultUpcoming) {
      if (!initTargetMatchdayId) setInitTargetMatchdayId(defaultUpcoming.id);
      if (!rolloverTargetMatchdayId) setRolloverTargetMatchdayId(defaultUpcoming.id);
    }
  }, [matchdays, currentMatchdayId, initTargetMatchdayId, rolloverTargetMatchdayId]);

  const uninitializedManagers = useMemo(
    () => existingManagers.filter((m) => !m.hasTransferState),
    [existingManagers],
  );

  async function handleInitializeSeason() {
    if (!db || !auth?.currentUser || !initTargetMatchdayId) return;
    setBusy(true);
    try {
      const result = await initializeSeasonTransfersAdmin({
        db,
        actorUid: auth.currentUser.uid,
        targetMatchdayId: initTargetMatchdayId,
        defaultInitialFreeTransfers: defaultInitialFt,
        managers: uninitializedManagers.map((m) => ({
          uid: m.uid,
          username: m.username,
          initialFreeTransfers: perManagerInitialFt[m.uid] ?? defaultInitialFt,
        })),
      });
      setMatchdays(
        matchdays.map((m) =>
          m.id === initTargetMatchdayId ? { ...m, freeTransfersGranted: true } : m,
        ),
      );
      invalidateSeasonCache();
      setNotice(
        `Initialized transfers for ${result.initializedCount} existing manager(s) (${result.backfilledSnapshots} squad snapshots preserved).`,
      );
      await loadTransferWorkspace();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Initialization failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleGrantGameweekRollover() {
    if (!db || !auth?.currentUser || !rolloverTargetMatchdayId) return;
    setBusy(true);
    try {
      const result = await grantGameweekFreeTransfersAdmin({
        db,
        actorUid: auth.currentUser.uid,
        targetMatchdayId: rolloverTargetMatchdayId,
        setAsCurrentMatchday: true,
      });
      setMatchdays(
        matchdays.map((m) =>
          m.id === rolloverTargetMatchdayId ? { ...m, freeTransfersGranted: true } : m,
        ),
      );
      invalidateSeasonCache();
      setNotice(
        result.alreadyGranted
          ? 'Free transfers were already granted for that gameweek. No duplicate grant was issued.'
          : `Granted +1 free transfer (max ${MAX_FREE_TRANSFERS}) to ${result.grantedCount} manager(s) and opened the gameweek.`,
      );
      await loadTransferWorkspace();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not grant free transfers.');
    } finally {
      setBusy(false);
    }
  }

  function openAdjustModal(state: ManagerTransferState) {
    setAdjustTarget(state);
    setAdjustMatchdayId(state.currentMatchdayId || rolloverTargetMatchdayId || initTargetMatchdayId);
    setAdjustOpeningFt(state.openingFreeTransfers);
    setAdjustTransfersMade(state.transfersMadeInCurrentGw);
    setAdjustReason('');
  }

  async function submitAdjustment() {
    if (!db || !auth?.currentUser || !adjustTarget) return;
    setBusy(true);
    try {
      const updated = await adminCorrectManagerTransfers({
        db,
        actorUid: auth.currentUser.uid,
        targetUid: adjustTarget.uid,
        matchdayId: adjustMatchdayId,
        newOpeningFreeTransfers: adjustOpeningFt,
        newTransfersMade: adjustTransfersMade,
        reason: adjustReason,
      });
      invalidateSeasonCache();
      setNotice(
        `Updated ${adjustTarget.username}: ${updated.remainingFreeTransfers} FT remaining, −${updated.pointsDeduction} pts deduction.`,
      );
      setAdjustTarget(null);
      await loadTransferWorkspace();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not apply adjustment.');
    } finally {
      setBusy(false);
    }
  }

  async function submitReverseTransfer() {
    if (!db || !auth?.currentUser || !reverseTarget) return;
    setBusy(true);
    try {
      await adminReverseTransferRecord({
        db,
        actorUid: auth.currentUser.uid,
        record: reverseTarget,
        restoreSquadPlayer: reverseRestorePlayer,
        reason: reverseReason,
      });
      invalidateSeasonCache();
      setNotice(
        `Reversed transfer #${reverseTarget.transferNumberInGameweek} for ${reverseTarget.username} with audit log.`,
      );
      setReverseTarget(null);
      await loadTransferWorkspace();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not reverse transfer.');
    } finally {
      setBusy(false);
    }
  }

  const filteredHistory = history.filter((item) => {
    const mdMatch = filterMatchdayId === 'ALL' || item.matchdayId === filterMatchdayId;
    const userMatch =
      !filterUsername.trim() ||
      item.username.toLowerCase().includes(filterUsername.trim().toLowerCase()) ||
      item.playerOutName.toLowerCase().includes(filterUsername.trim().toLowerCase()) ||
      item.playerInName.toLowerCase().includes(filterUsername.trim().toLowerCase());
    return mdMatch && userMatch;
  });

  if (loading) {
    return <div className="admin-loading">Loading transfer balances and history…</div>;
  }

  return (
    <div className="admin-transfers-stack">
      <section className="admin-card">
        <div className="card-heading">
          <div>
            <h3>
              <ShieldCheck size={16} /> Season transfer activation
            </h3>
            <p>
              Initialize free transfer balances for existing managers without awarding transfers for
              past gameweeks. Default is 1 free transfer; adjust before activating if needed.
            </p>
          </div>
          <span className={`status ${transfersInitialized ? 'published' : 'draft'}`}>
            {transfersInitialized ? 'Activated' : 'Not initialized'}
          </span>
        </div>

        <div className="admin-transfer-controls">
          <label>
            Starting active gameweek
            <select
              value={initTargetMatchdayId}
              onChange={(e) => setInitTargetMatchdayId(e.target.value)}
            >
              <option value="">Choose draft gameweek</option>
              {draftMatchdays.map((m) => {
                const deadlineStr = m.deadlineIso
                  ? new Date(m.deadlineIso).toLocaleDateString('en-GB', {
                      day: 'numeric',
                      month: 'short',
                    })
                  : 'no deadline';
                const expired = m.deadlineIso ? Date.parse(m.deadlineIso) <= Date.now() : false;
                return (
                  <option key={m.id} value={m.id}>
                    {m.name} · {deadlineStr}
                    {expired ? ' (deadline passed)' : ''}
                  </option>
                );
              })}
            </select>
          </label>
          <label>
            Default initial free transfers (1–5)
            <input
              type="number"
              min={1}
              max={MAX_FREE_TRANSFERS}
              value={defaultInitialFt}
              onChange={(e) => {
                const next = Math.max(
                  1,
                  Math.min(MAX_FREE_TRANSFERS, Number(e.target.value) || 1),
                );
                setDefaultInitialFt(next);
              }}
            />
          </label>
          <button
            type="button"
            className="button small"
            disabled={busy || !initTargetMatchdayId || (transfersInitialized && uninitializedManagers.length === 0)}
            onClick={() => void handleInitializeSeason()}
          >
            {busy
              ? 'Activating…'
              : transfersInitialized
                ? `Initialize ${uninitializedManagers.length} uninitialized manager(s)`
                : 'Activate & initialize balances'}{' '}
            <Check size={14} />
          </button>
        </div>

        {uninitializedManagers.length > 0 && (
          <div className="admin-table compact-table">
            <div className="admin-table-head">
              <span>MANAGER</span>
              <span>SQUAD</span>
              <span>INITIAL FREE TRANSFERS</span>
              <span />
            </div>
            {uninitializedManagers.map((m) => (
              <div className="admin-row" key={m.uid}>
                <b>{m.username}</b>
                <span>{m.squadSize}/15 players</span>
                <span>
                  <input
                    type="number"
                    min={1}
                    max={MAX_FREE_TRANSFERS}
                    aria-label={`Initial free transfers for ${m.username}`}
                    value={perManagerInitialFt[m.uid] ?? defaultInitialFt}
                    onChange={(e) =>
                      setPerManagerInitialFt((prev) => ({
                        ...prev,
                        [m.uid]: Math.max(
                          1,
                          Math.min(MAX_FREE_TRANSFERS, Number(e.target.value) || 1),
                        ),
                      }))
                    }
                  />
                </span>
                <span className="status draft">Pending</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="admin-card">
        <div className="card-heading">
          <div>
            <h3>
              <ArrowLeftRight size={16} /> Gameweek rollover (+1 free transfer)
            </h3>
            <p>
              Open a gameweek and grant exactly 1 new free transfer per manager (capped at 5). Safe
              and idempotent — running it multiple times or with multiple fixtures never grants
              duplicates.
            </p>
          </div>
          <button
            type="button"
            className="button secondary small"
            onClick={() => void loadTransferWorkspace()}
          >
            <RefreshCw size={14} /> Refresh
          </button>
        </div>

        <div className="admin-transfer-controls">
          <label>
            Target draft gameweek
            <select
              value={rolloverTargetMatchdayId}
              onChange={(e) => setRolloverTargetMatchdayId(e.target.value)}
            >
              <option value="">Choose draft gameweek</option>
              {draftMatchdays.map((m) => {
                const deadlineStr = m.deadlineIso
                  ? new Date(m.deadlineIso).toLocaleDateString('en-GB', {
                      day: 'numeric',
                      month: 'short',
                    })
                  : 'no deadline';
                const expired = m.deadlineIso ? Date.parse(m.deadlineIso) <= Date.now() : false;
                return (
                  <option key={m.id} value={m.id}>
                    {m.name} · {deadlineStr}
                    {expired ? ' (deadline passed)' : ''} ·{' '}
                    {m.freeTransfersGranted ? 'FTs granted' : 'Pending grant'}
                  </option>
                );
              })}
            </select>
          </label>
          <button
            type="button"
            className="button small"
            disabled={busy || !rolloverTargetMatchdayId}
            onClick={() => void handleGrantGameweekRollover()}
          >
            Open gameweek &amp; grant +1 FT <ArrowRight size={14} />
          </button>
        </div>

        <div className="admin-table compact-table">
          <div className="admin-table-head">
            <span>GAMEWEEK</span>
            <span>STATUS</span>
            <span>FT ALLOWANCE</span>
            <span>ACTIVE</span>
          </div>
          {matchdays.map((m) => (
            <div className="admin-row" key={m.id}>
              <b>
                {String(m.number).padStart(2, '0')} <span>{m.name}</span>
              </b>
              <span className={`status ${m.status}`}>{m.status}</span>
              <span>{m.freeTransfersGranted ? 'Granted (1x)' : 'Not granted'}</span>
              <span>{m.id === currentMatchdayId ? 'Current' : '—'}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="admin-card">
        <div className="card-heading">
          <div>
            <h3>
              <SlidersHorizontal size={16} /> Manager transfer balances
            </h3>
            <p>Inspect free transfers and points hits, or apply controlled admin adjustments.</p>
          </div>
        </div>
        {managerStates.length === 0 ? (
          <div className="admin-empty">No manager transfer balances initialized yet.</div>
        ) : (
          <div className="admin-table compact-table">
            <div className="admin-table-head">
              <span>MANAGER</span>
              <span>GAMEWEEK · FT</span>
              <span>USED / HIT</span>
              <span />
            </div>
            {managerStates.map((s) => (
              <div className="admin-row" key={s.uid}>
                <b>{s.username}</b>
                <span>
                  GW {s.currentMatchdayNumber} · {s.remainingFreeTransfers}/{MAX_FREE_TRANSFERS} FT
                  (open {s.openingFreeTransfers})
                </span>
                <span>
                  {s.transfersMadeInCurrentGw} made ·{' '}
                  {s.pointsDeductionInCurrentGw > 0 ? `−${s.pointsDeductionInCurrentGw} pts` : '0 pts'}
                </span>
                <button
                  type="button"
                  className="button secondary small"
                  onClick={() => openAdjustModal(s)}
                >
                  Correct
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="admin-card">
        <div className="card-heading">
          <div>
            <h3>Transfer history &amp; corrections</h3>
            <p>Inspect confirmed player replacements across the league.</p>
          </div>
        </div>
        <div className="admin-filters">
          <input
            placeholder="Filter by manager or player"
            value={filterUsername}
            onChange={(e) => setFilterUsername(e.target.value)}
          />
          <select
            aria-label="Filter transfer history by gameweek"
            value={filterMatchdayId}
            onChange={(e) => setFilterMatchdayId(e.target.value)}
          >
            <option value="ALL">All gameweeks</option>
            {matchdays.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
        {filteredHistory.length === 0 ? (
          <div className="admin-empty">No confirmed transfers match the current filter.</div>
        ) : (
          <div className="transfer-history-list">
            {filteredHistory.slice(0, 100).map((item) => (
              <div
                key={item.id}
                className={`transfer-history-row${
                  item.status === 'reversed_by_admin' ? ' reversed' : ''
                }`}
              >
                <div className="transfer-history-meta">
                  <strong>@{item.username}</strong>
                  <span className="pill">{item.matchdayName || item.matchdayId}</span>
                  <small>
                    #{item.transferNumberInGameweek} ·{' '}
                    {item.confirmedAt ? new Date(item.confirmedAt).toLocaleString() : '—'}
                  </small>
                </div>
                <div className="transfer-history-move">
                  <span className="transfer-out-chip">
                    OUT · {item.playerOutName} ({item.playerOutPosition})
                  </span>
                  <ArrowRight size={14} />
                  <span className="transfer-in-chip">
                    IN · {item.playerInName} ({item.playerInPosition})
                  </span>
                </div>
                <div className="transfer-history-cost">
                  {item.status === 'reversed_by_admin' ? (
                    <span className="status draft">Reversed</span>
                  ) : (
                    <>
                      <span className={item.isExtraTransfer ? 'hit-badge' : 'free-badge'}>
                        {item.isExtraTransfer ? `−${item.pointsDeduction} pts` : 'Free'}
                      </span>
                      <button
                        type="button"
                        className="button secondary small"
                        onClick={() => {
                          setReverseTarget(item);
                          setReverseRestorePlayer(true);
                          setReverseReason('');
                        }}
                      >
                        <RotateCcw size={12} /> Reverse
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="admin-card">
        <div className="card-heading">
          <div>
            <h3>Transfer audit trail</h3>
            <p>Immutable log of initializations, gameweek grants, and admin corrections.</p>
          </div>
        </div>
        {audits.length === 0 ? (
          <div className="admin-empty">No transfer audit entries recorded yet.</div>
        ) : (
          <div className="transfer-audit-list">
            {audits.slice(0, 40).map((entry) => (
              <div key={entry.id} className="transfer-audit-row">
                <div>
                  <strong>{entry.action}</strong>
                  <p>{entry.reason}</p>
                </div>
                <small>
                  {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : 'Just now'}
                </small>
              </div>
            ))}
          </div>
        )}
      </section>

      {adjustTarget && (
        <div className="modal-backdrop">
          <div className="edit-modal">
            <button
              type="button"
              className="modal-close"
              onClick={() => setAdjustTarget(null)}
              aria-label="Close"
            >
              <X size={18} />
            </button>
            <div className="eyebrow">CONTROLLED CORRECTION</div>
            <h3>Adjust {adjustTarget.username}</h3>
            <label>
              Gameweek
              <select
                value={adjustMatchdayId}
                onChange={(e) => setAdjustMatchdayId(e.target.value)}
              >
                {matchdays.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="form-two">
              <label>
                Opening free transfers (0–5)
                <input
                  type="number"
                  min={0}
                  max={MAX_FREE_TRANSFERS}
                  value={adjustOpeningFt}
                  onChange={(e) => setAdjustOpeningFt(Number(e.target.value))}
                />
              </label>
              <label>
                Confirmed transfers in GW
                <input
                  type="number"
                  min={0}
                  value={adjustTransfersMade}
                  onChange={(e) => setAdjustTransfersMade(Number(e.target.value))}
                />
              </label>
            </div>
            <label>
              Audit reason (required)
              <input
                required
                placeholder="Explain why this correction is being made"
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
              />
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setAdjustTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button"
                disabled={busy || !adjustReason.trim()}
                onClick={() => void submitAdjustment()}
              >
                Save correction <Check size={15} />
              </button>
            </div>
          </div>
        </div>
      )}

      {reverseTarget && (
        <div className="modal-backdrop">
          <div className="edit-modal">
            <button
              type="button"
              className="modal-close"
              onClick={() => setReverseTarget(null)}
              aria-label="Close"
            >
              <X size={18} />
            </button>
            <div className="eyebrow">ADMIN REVERSAL</div>
            <h3>Reverse transfer for {reverseTarget.username}</h3>
            <p>
              {reverseTarget.playerOutName} → {reverseTarget.playerInName} (
              {reverseTarget.matchdayName})
            </p>
            <label className="played-check">
              <input
                type="checkbox"
                checked={reverseRestorePlayer}
                onChange={(e) => setReverseRestorePlayer(e.target.checked)}
              />{' '}
              Restore {reverseTarget.playerOutName} in place of {reverseTarget.playerInName}
            </label>
            <label>
              Audit reason (required)
              <input
                required
                placeholder="Reason for reversing this transfer"
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
              />
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setReverseTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button"
                disabled={busy || !reverseReason.trim()}
                onClick={() => void submitReverseTransfer()}
              >
                Confirm reversal <Check size={15} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
