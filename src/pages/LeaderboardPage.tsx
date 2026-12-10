import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Award, Crown, Trophy } from 'lucide-react';
import { auth, db } from '../firebase';
import type { Session } from '../app/model';
import {
  computeGameweekWinners,
  computeOverallWinners,
  getGameweekLeaderboardRows,
  type SeasonRow,
} from '../lib/fantasyScoring';
import {
  fetchLeagueScoringSnapshot,
  type PlayerAggregateStats,
  type PublishedMatchdayData,
} from '../lib/publishedScoringQueries';
import { usePlayerPool } from '../hooks/usePlayerPool';
import { PageTitle } from '../components/PageTitle';
import { LeaderboardTable } from '../components/LeaderboardTable';
import { PlayerGameweekPointsTable } from '../components/PlayerGameweekPointsTable';

type LeaderboardView = 'overall' | 'gameweeks' | 'players';

export function Leaderboard({ session }: { session?: Session }) {
  const isSignedIn = Boolean(session?.user || auth?.currentUser);
  const { players } = usePlayerPool();
  const [seasonRows, setSeasonRows] = useState<SeasonRow[]>([]);
  const [matchdays, setMatchdays] = useState<PublishedMatchdayData[]>([]);
  const [playerStatsById, setPlayerStatsById] = useState<Record<string, PlayerAggregateStats>>({});
  const [selectedMatchdayId, setSelectedMatchdayId] = useState('');
  const [view, setView] = useState<LeaderboardView>('overall');
  const [loading, setLoading] = useState(Boolean(db));
  const [error, setError] = useState('');

  useEffect(() => {
    if (!db) return;
    const firestore = db;
    let live = true;
    setLoading(true);
    fetchLeagueScoringSnapshot(firestore)
      .then((snapshot) => {
        if (!live) return;
        setSeasonRows(snapshot.seasonRows);
        setMatchdays(snapshot.matchdays);
        setPlayerStatsById(snapshot.playerStatsById);
        setSelectedMatchdayId((prev) =>
          snapshot.matchdays.some((m) => m.id === prev) ? prev : (snapshot.matchdays[0]?.id ?? ''),
        );
      })
      .catch((e) => {
        console.error('Could not calculate public leaderboard', e);
        if (live) setError('Could not load published leaderboard data.');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);

  const overallWinners = useMemo(() => computeOverallWinners(seasonRows), [seasonRows]);
  const gameweekWinners = useMemo(
    () => computeGameweekWinners(seasonRows, matchdays),
    [seasonRows, matchdays],
  );
  const latestGwSummary = gameweekWinners[0];
  const selectedMatchday =
    matchdays.find((m) => m.id === selectedMatchdayId) ?? matchdays[0] ?? null;
  const selectedGwRows = useMemo(
    () => (selectedMatchday ? getGameweekLeaderboardRows(seasonRows, selectedMatchday.id) : []),
    [seasonRows, selectedMatchday],
  );

  return (
    <div className="container page">
      <PageTitle
        eyebrow="THE SEASON TABLE"
        title="Overall & Gameweek Winners."
        desc="Track overall season standings, every individual gameweek winner, and how players earned points across the season."
      />
      <div className="league-photo-strip leaderboard-photo">
        <img
          src="/images/isl/isl3.jpeg"
          alt="Players celebrate a goal in an Indian Super League match"
        />
        <div>
          <span>ONE LEAGUE · EVERY FAN</span>
          <strong>Chase the overall crown and weekly honours.</strong>
        </div>
      </div>

      {!loading && seasonRows.length > 0 && (
        <section className="winner-spotlight-grid" aria-label="League winners">
          <article className="winner-spotlight-card overall">
            <div className="winner-card-eyebrow">
              <Crown size={14} /> OVERALL SEASON LEADER
            </div>
            <h3>
              {overallWinners.winners.length
                ? overallWinners.winners.map((w) => w.username).join(' & ')
                : '—'}
            </h3>
            <p className="winner-card-score">
              <strong>{overallWinners.topScore ?? 0}</strong> pts
              {overallWinners.winners.length === 1 &&
                overallWinners.winners[0].transferDeduction > 0 && (
                  <small>
                    {' '}
                    ({overallWinners.winners[0].grossPoints} gross −{' '}
                    {overallWinners.winners[0].transferDeduction} transfer hits)
                  </small>
                )}
            </p>
            <span className="winner-card-meta">
              Leading {seasonRows.length} manager{seasonRows.length === 1 ? '' : 's'} across{' '}
              {matchdays.length} published gameweek{matchdays.length === 1 ? '' : 's'}
            </span>
          </article>

          <article className="winner-spotlight-card weekly">
            <div className="winner-card-eyebrow">
              <Trophy size={14} /> LATEST GAMEWEEK WINNER · {latestGwSummary?.name ?? 'GW'}
            </div>
            <h3>
              {latestGwSummary?.winners.length
                ? latestGwSummary.winners.map((w) => w.username).join(' & ')
                : '—'}
            </h3>
            <p className="winner-card-score">
              <strong>{latestGwSummary?.topScore ?? 0}</strong> pts
              {latestGwSummary?.winners.length === 1 &&
                latestGwSummary.winners[0].transferDeduction > 0 && (
                  <small>
                    {' '}
                    ({latestGwSummary.winners[0].grossPoints} gross −{' '}
                    {latestGwSummary.winners[0].transferDeduction} hit)
                  </small>
                )}
            </p>
            <button
              type="button"
              className="text-link"
              onClick={() => setView('gameweeks')}
            >
              View all gameweek winners <ArrowRight size={14} />
            </button>
          </article>
        </section>
      )}

      <div className="leaderboard-layout">
        <div className="leaderboard-main">
          <div className="leader-tabs" role="tablist" aria-label="Leaderboard sections">
            <button
              type="button"
              role="tab"
              aria-selected={view === 'overall'}
              className={'leader-tab ' + (view === 'overall' ? 'active' : '')}
              onClick={() => setView('overall')}
            >
              Overall standings
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'gameweeks'}
              className={'leader-tab ' + (view === 'gameweeks' ? 'active' : '')}
              onClick={() => setView('gameweeks')}
            >
              Gameweek winners ({gameweekWinners.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'players'}
              className={'leader-tab ' + (view === 'players' ? 'active' : '')}
              onClick={() => setView('players')}
            >
              Player GW points
            </button>
          </div>

          {error ? (
            <div className="empty-data-state" role="status">
              {error}
            </div>
          ) : loading ? (
            <div className="empty-data-state" role="status">
              Calculating standings from published gameweek scores…
            </div>
          ) : !matchdays.length ? (
            <div className="empty-data-state" role="status">
              No published scores and squads are available yet.
            </div>
          ) : (
            <>
              {view === 'overall' && (
                <>
                  <div className="leader-controls">
                    <span className="pill">OVERALL SEASON STANDINGS</span>
                    <span className="muted">
                      Net total = sum of all gameweeks (with captain 2× &amp; −4 transfer hits)
                    </span>
                  </div>
                  {seasonRows.length ? (
                    <LeaderboardTable rows={seasonRows} />
                  ) : (
                    <div className="empty-data-state" role="status">
                      No managers with published squads yet.
                    </div>
                  )}
                </>
              )}

              {view === 'gameweeks' && (
                <div className="gw-winners-panel">
                  <div className="gw-winners-grid">
                    {gameweekWinners.map((gw) => {
                      const active = gw.matchdayId === selectedMatchday?.id;
                      return (
                        <button
                          type="button"
                          key={gw.matchdayId}
                          className={'gw-winner-tile ' + (active ? 'active' : '')}
                          onClick={() => setSelectedMatchdayId(gw.matchdayId)}
                        >
                          <div className="gw-winner-tile-head">
                            <span>{gw.name}</span>
                            <Award size={14} />
                          </div>
                          <strong>
                            {gw.winners.length
                              ? gw.winners.map((w) => w.username).join(' & ')
                              : 'No scores'}
                          </strong>
                          <small>
                            {gw.topScore !== null ? `${gw.topScore} pts` : '—'}
                            {gw.winners.length > 1 ? ' (Tie)' : ''}
                          </small>
                        </button>
                      );
                    })}
                  </div>

                  {selectedMatchday && (
                    <>
                      <div className="leader-controls">
                        <span className="pill">{selectedMatchday.name.toUpperCase()} TABLE</span>
                        <label className="gw-select-inline">
                          <span>Gameweek:</span>
                          <select
                            value={selectedMatchday.id}
                            onChange={(e) => setSelectedMatchdayId(e.target.value)}
                          >
                            {matchdays.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name} ({m.published})
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      {selectedGwRows.length ? (
                        <LeaderboardTable rows={selectedGwRows} />
                      ) : (
                        <div className="empty-data-state" role="status">
                          No managers participated in {selectedMatchday.name}.
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {view === 'players' && selectedMatchday && (
                <>
                  <div className="leader-controls">
                    <span className="pill">PLAYER GAMEWEEK POINTS</span>
                    <label className="gw-select-inline">
                      <span>Gameweek:</span>
                      <select
                        value={selectedMatchday.id}
                        onChange={(e) => setSelectedMatchdayId(e.target.value)}
                      >
                        {matchdays.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.published})
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <PlayerGameweekPointsTable
                    players={players}
                    matchdayScores={selectedMatchday.scoresByPlayer}
                    playerTotalsById={playerStatsById}
                    matchdayLabel={selectedMatchday.name}
                  />
                </>
              )}
            </>
          )}
          <p className="table-note">
            Rankings update immediately when published scores or confirmed squads change. Transfer
            deductions (−4 per extra transfer) are applied once per gameweek.
          </p>
        </div>

        <aside className="leader-aside">
          <div className="side-panel spotlight">
            <div className="eyebrow">YOUR SEASON</div>
            <h3>{isSignedIn ? 'Ready for the next gameweek?' : 'Your name belongs up here.'}</h3>
            <p>
              {isSignedIn
                ? 'Manage your line-up, captain and transfers to climb the table.'
                : 'Pick your squad and start building your place on the table.'}
            </p>
            <Link className="button full" to={isSignedIn ? '/squad' : '/register'}>
              {isSignedIn ? 'Manage your squad' : 'Join the league'} <ArrowRight size={15} />
            </Link>
          </div>
          <div className="side-panel">
            <div className="eyebrow">HOW SCORING WORKS</div>
            <h3>Simple by design.</h3>
            <p>
              Matchday points come from published player match stats. Captains score 2×, and the
              vice-captain scores 2× only if the captain plays zero minutes. Eligible bench players
              automatically replace starters who do not play, and extra transfer deductions (−4 pts)
              are subtracted from each gameweek&apos;s total.
            </p>
            <Link className="text-link" to="/rules">
              Full scoring rules <ArrowRight size={15} />
            </Link>
          </div>
          <div className="trophy-mini-card">
            <img src="/images/isl/isl8.jpeg" alt="The Indian Super League trophy" />
            <div>
              <span>THE PRIZE</span>
              <strong>Make every point count.</strong>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
