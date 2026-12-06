import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, ShieldCheck } from 'lucide-react';
import { collection, doc, getDocs, getDoc } from 'firebase/firestore';
import { db } from '../../firebase';

type FootballFixtureRow = {
  id: string;
  goalApiId: string;
  date?: string;
  status?: string;
  homeTeamName?: string;
  awayTeamName?: string;
  homeGoals?: number;
  awayGoals?: number;
  round?: string;
  fantasyMatchdayId?: string;
  gameweekNumber?: number;
  gameweekName?: string;
  statisticsReviewRequired?: boolean;
};

type SyncMetadata = {
  preview?: Record<string, unknown>;
  lastPreviewAt?: unknown;
  lastSyncAt?: unknown;
  lastRunStatus?: string;
  lastFailure?: string | null;
  lastFailures?: string[];
  lastCounts?: Record<string, number>;
  quotaRemaining?: number | null;
  quotaLimit?: number | null;
};
function displayTime(value: unknown): string {
  if (!value || typeof value !== 'object' || !('toDate' in value)) return '—';
  const date = (value as { toDate: () => Date }).toDate();
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function displayCount(value: unknown): string | number {
  return asNumber(value) ?? '—';
}

function displayCoverage(value: unknown): string {
  return typeof value === 'boolean' ? (value ? 'yes' : 'no') : '—';
}

export function AdminDataSync() {
  const [metadata, setMetadata] = useState<SyncMetadata>({});
  const [fixtures, setFixtures] = useState<FootballFixtureRow[]>([]);
  const [loading, setLoading] = useState(Boolean(db));
  const [loadingMessage, setLoadingMessage] = useState('');

  const loadData = useCallback(async () => {
    if (!db) return;
    setLoading(true);
    setLoadingMessage('');
    try {
      const [metadataSnapshot, fixtureSnapshot] = await Promise.all([
        getDoc(doc(db, 'integrations', 'goalApi')),
        getDocs(collection(db, 'footballFixtures')),
      ]);
      setMetadata((metadataSnapshot.data() ?? {}) as SyncMetadata);
      setFixtures(
        fixtureSnapshot.docs
          .map((snapshot) => {
            const row = snapshot.data();
            return {
              id: snapshot.id,
              goalApiId: String(row.goalApiId ?? row.apiFootballId ?? ''),
              date: typeof row.date === 'string' ? row.date : undefined,
              status: typeof row.status === 'string' ? row.status : undefined,
              homeTeamName: typeof row.homeTeamName === 'string' ? row.homeTeamName : undefined,
              awayTeamName: typeof row.awayTeamName === 'string' ? row.awayTeamName : undefined,
              homeGoals: asNumber(row.homeGoals),
              awayGoals: asNumber(row.awayGoals),
              round: typeof row.round === 'string' ? row.round : undefined,
              fantasyMatchdayId:
                typeof row.fantasyMatchdayId === 'string' ? row.fantasyMatchdayId : undefined,
              gameweekNumber: asNumber(row.gameweekNumber),
              gameweekName: typeof row.gameweekName === 'string' ? row.gameweekName : undefined,
              statisticsReviewRequired: row.statisticsReviewRequired === true,
            };
          })
          .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')),
      );
    } catch (error) {
      setLoadingMessage(
        error instanceof Error
          ? `Could not read sync status: ${error.message}`
          : 'Could not read sync status. Confirm admin access and Firestore rules.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const preview = metadata.preview ?? {};
  const failures = metadata.lastFailures ?? [];
  const previewFailures = Array.isArray(preview.failures) ? preview.failures : [];
  const coverage =
    preview.coverage && typeof preview.coverage === 'object'
      ? (preview.coverage as Record<string, unknown>)
      : {};
  const requestEstimate = asNumber(preview.estimatedRequests);
  const quotaRemaining = asNumber(preview.quotaRemaining) ?? asNumber(metadata.quotaRemaining);
  const visibleFixtures = fixtures.slice(0, 100);

  return (
    <div className="admin-sync">
      <section className="admin-card">
        <div className="card-heading">
          <div>
            <h3>GOAL API data sync</h3>
            <p>
              Run the importer on your Ubuntu laptop. This dashboard reads cached status and
              fixtures from Firestore; the browser never receives the API key.
            </p>
          </div>
          <button
            className="button secondary small"
            onClick={() => void loadData()}
            disabled={loading}
          >
            <RefreshCw size={14} /> {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        {!db && (
          <p className="admin-sync-message">
            Connect Firebase to read sync status and cached fixtures.
          </p>
        )}
        {loadingMessage && <p className="admin-sync-error">{loadingMessage}</p>}
        <div className="admin-metrics sync-metrics">
          <div>
            <span>LAST SYNC</span>
            <b className="metric-date">{displayTime(metadata.lastSyncAt)}</b>
          </div>
          <div>
            <span>PREVIEW REQUEST ESTIMATE</span>
            <b>{requestEstimate ?? '—'}</b>
          </div>
          <div>
            <span>REMAINING QUOTA</span>
            <b>{quotaRemaining ?? 'Not reported'}</b>
          </div>
          <div>
            <span>LAST RUN</span>
            <b className="metric-date">{metadata.lastRunStatus ?? 'No import yet'}</b>
          </div>
        </div>
        {Object.keys(preview).length > 0 && (
          <div className="sync-summary">
            <div className="sync-summary-title">
              <ShieldCheck size={16} /> Latest dry-run preview
            </div>
            <p>
              {String(preview.leagueName ?? 'Indian Super League')} · season{' '}
              {String(preview.season ?? '—')} · {displayCount(preview.teams)} clubs ·{' '}
              {displayCount(preview.players)} player profiles · {displayCount(preview.fixtures)}{' '}
              fixtures · {displayCount(preview.gameweeks)} gameweeks ·{' '}
              {displayCount(preview.completedFixtures)} completed
            </p>
            <p>Preview created: {displayTime(metadata.lastPreviewAt)}</p>
            <p>
              Scope: {String(preview.scope ?? '—')} · endpoints documented: team squads{' '}
              {displayCoverage(coverage.players)} · events {displayCoverage(coverage.events)} ·{' '}
              lineups {displayCoverage(coverage.lineups)} · team statistics{' '}
              {displayCoverage(coverage.teamStatistics)}
            </p>
            <p>
              This preview requests: {String(preview.requestsUsed ?? '—')} · detail batch size:{' '}
              {displayCount(preview.detailFixtures)} fixtures · endpoint responses: events{' '}
              {displayCount(preview.eventsAvailable)}, lineups{' '}
              {displayCount(preview.lineupsAvailable)}, team stats{' '}
              {displayCount(preview.teamStatisticsAvailable)}
            </p>
            <p>
              Fixture responses with non-empty player-stat payloads:{' '}
              {displayCount(preview.playerStatPayloadsObserved)}. Any such payload remains
              review-only until fields are verified; use manual fantasy scoring.
            </p>
            {previewFailures.length > 0 && (
              <p className="admin-sync-error">
                {previewFailures.length} preview warning(s) recorded.
              </p>
            )}
          </div>
        )}
        {metadata.lastFailure && (
          <p className="admin-sync-error">
            <AlertTriangle size={15} /> Last sync issue: {metadata.lastFailure}
          </p>
        )}
        {failures.length > 0 && (
          <details className="sync-failures">
            <summary>{failures.length} sync warnings or failures</summary>
            <ul>
              {failures.map((failure, index) => (
                <li key={`${index}-${failure}`}>{failure}</li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section className="admin-card sync-commands">
        <div className="card-heading">
          <div>
            <h3>Local sync steps</h3>
            <p>
              Discovery and preview call GOAL API. Apply writes the saved preview to Firestore after
              an explicit confirmation.
            </p>
          </div>
        </div>
        <ol>
          <li>
            <code>npm --prefix scripts/sync install</code>
          </li>
          <li>
            <code>cp scripts/sync/.env.example scripts/sync/.env</code>, then add your GOAL API key
            and local service-account path.
          </li>
          <li>
            <code>npm --prefix scripts/sync run discover</code> — copy an exact returned league ID
            and season.
          </li>
          <li>
            <code>
              npm --prefix scripts/sync run preview -- --league-id &lt;ID&gt; --season &lt;YEAR&gt;
              --scope catalog
            </code>
          </li>
          <li>
            <code>npm --prefix scripts/sync run apply</code> — inspect and confirm the plan in the
            terminal.
          </li>
          <li>
            After catalog import, run detail previews in small batches with{' '}
            <code>--scope details --fixture-limit 5</code>, then apply. Repeat to process the next
            completed fixtures.
          </li>
        </ol>
        <p className="sync-safety-note">
          The local importer owns the API key and service account. Existing player prices, active
          status and admin edits are kept. Fixture sync generates gameweeks from the schedule. New
          imported players stay inactive until an admin sets their fantasy price and activates them
          in Player Market. GOAL API detail sync stores events, lineups and team match statistics.
          It does not provide documented per-player match statistics, so enter fixture statistics
          with the Gameweek CSV workflow or use the manual gameweek score editor for corrections.
        </p>
      </section>

      <section className="admin-card">
        <div className="card-heading">
          <div>
            <h3>Automatic gameweek assignment</h3>
            <p>
              Fixture sync creates gameweek records and assigns every dated fixture automatically.
              Enter individual fixture statistics in Gameweek &amp; Scores.
            </p>
          </div>
          <span>{fixtures.length} cached fixtures</span>
        </div>
        {fixtures.length === 0 ? (
          <div className="admin-empty">
            No cached fixtures yet. Run discovery and a confirmed local sync.
          </div>
        ) : (
          <div className="sync-fixture-list">
            {visibleFixtures.map((fixture) => (
              <div className="sync-fixture-row" key={fixture.id}>
                <div>
                  <strong>
                    {fixture.homeTeamName ?? '—'} {fixture.homeGoals ?? '–'} :{' '}
                    {fixture.awayGoals ?? '–'} {fixture.awayTeamName ?? '—'}
                  </strong>
                  <small>
                    {fixture.date ? new Date(fixture.date).toLocaleString() : 'Date unavailable'} ·{' '}
                    {fixture.status ?? 'Status unknown'}
                  </small>
                  {fixture.statisticsReviewRequired && (
                    <small className="sync-review">Player stats need review</small>
                  )}
                </div>
                <span className="sync-gameweek-label">
                  {fixture.gameweekName ?? fixture.round ?? 'Pending fixture sync'}
                </span>
              </div>
            ))}
            {fixtures.length > visibleFixtures.length && (
              <p className="admin-sync-message">
                Showing the latest {visibleFixtures.length} of {fixtures.length} cached fixtures.
              </p>
            )}
          </div>
        )}
      </section>

      <section className="admin-card">
        <div className="card-heading">
          <div>
            <h3>Fantasy scoring remains manual</h3>
            <p>
              GOAL API exposes fixture events, lineups and team-level statistics. It does not
              document individual player statistics for each match, so the importer will not guess
              player points. Use Matchday Scoring to enter or correct base points.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
