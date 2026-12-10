import { useEffect, useMemo, useState } from 'react';
import { Check, Target, Trophy } from 'lucide-react';
import { db } from '../firebase';
import {
  computeGameweekWinners,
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

export function Results() {
  const { players } = usePlayerPool();
  const [seasonRows, setSeasonRows] = useState<SeasonRow[]>([]);
  const [matchdays, setMatchdays] = useState<PublishedMatchdayData[]>([]);
  const [playerStatsById, setPlayerStatsById] = useState<Record<string, PlayerAggregateStats>>({});
  const [selectedMatchdayId, setSelectedMatchdayId] = useState('');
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
        console.error('Could not calculate gameweek results', e);
        if (live) setError('Could not load published gameweek results.');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);

  const selectedMatchday =
    matchdays.find((m) => m.id === selectedMatchdayId) ?? matchdays[0] ?? null;
  const rows = useMemo(
    () => (selectedMatchday ? getGameweekLeaderboardRows(seasonRows, selectedMatchday.id) : []),
    [seasonRows, selectedMatchday],
  );
  const gwSummary = useMemo(() => {
    if (!selectedMatchday) return null;
    return computeGameweekWinners(seasonRows, [selectedMatchday])[0] ?? null;
  }, [seasonRows, selectedMatchday]);

  return (
    <div className="container page">
      <PageTitle
        eyebrow="PUBLISHED MATCHDAY RESULTS"
        title="The points are in."
        desc="Inspect each published gameweek's manager standings, gameweek winner, and how every player earned points."
      />
      {selectedMatchday ? (
        <div className="results-photo-strip">
          <img src="/images/isl/isl4.jpeg" alt="ISL champions celebrate with their trophy" />
          <div className="results-photo-shade" />
          <div className="results-photo-copy">
            <div>
              <span className="pill">
                <Check size={13} /> PUBLISHED
              </span>
              <h2>{selectedMatchday.name}</h2>
            </div>
            <div className="results-header-right">
              {matchdays.length > 1 && (
                <select
                  aria-label="Select published gameweek"
                  value={selectedMatchday.id}
                  onChange={(e) => setSelectedMatchdayId(e.target.value)}
                >
                  {matchdays.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} · {m.published}
                    </option>
                  ))}
                </select>
              )}
              <span>{loading ? 'Calculating…' : selectedMatchday.published}</span>
            </div>
          </div>
        </div>
      ) : null}

      {gwSummary && gwSummary.winners.length > 0 && (
        <div className="results-winner-banner">
          <Trophy size={18} />
          <div>
            <strong>
              {selectedMatchday?.name} Winner
              {gwSummary.winners.length > 1 ? 's' : ''}:{' '}
              {gwSummary.winners.map((w) => w.username).join(' & ')}
            </strong>
            <span>
              {gwSummary.topScore} net pts
              {gwSummary.winners.length === 1 && gwSummary.winners[0].transferDeduction > 0
                ? ` (${gwSummary.winners[0].grossPoints} gross − ${gwSummary.winners[0].transferDeduction} transfer hit)`
                : ''}
            </span>
          </div>
        </div>
      )}

      {error ? (
        <div className="empty-data-state" role="status">
          {error}
        </div>
      ) : rows.length ? (
        <LeaderboardTable rows={rows} />
      ) : !loading ? (
        <div className="empty-data-state" role="status">
          No published gameweek results are available yet.
        </div>
      ) : null}

      {selectedMatchday && (
        <section className="results-player-breakdown-card">
          <div className="card-heading">
            <div>
              <h3>{selectedMatchday.name} · Player points breakdown</h3>
              <p>
                See how each player earned points in {selectedMatchday.name} and how it adds to their
                overall season score.
              </p>
            </div>
          </div>
          <PlayerGameweekPointsTable
            players={players}
            matchdayScores={selectedMatchday.scoresByPlayer}
            playerTotalsById={playerStatsById}
            matchdayLabel={selectedMatchday.name}
          />
        </section>
      )}

      <div className="result-info">
        <Target size={18} />
        <p>
          <b>How the scores work</b>
          <br />
          Each player has a published base score calculated from official match stats. Eligible bench
          players replace starters who play zero minutes while keeping a valid formation. Captain
          and vice-captain multipliers (2×) are applied cleanly; the vice-captain scores 2× only when
          the captain plays zero minutes. Extra transfer deductions (−4 points per extra transfer) are
          subtracted from your gameweek total.
        </p>
      </div>
    </div>
  );
}
