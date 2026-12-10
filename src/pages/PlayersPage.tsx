import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { db } from '../firebase';
import { PageTitle } from '../components/PageTitle';
import { usePlayerPool } from '../hooks/usePlayerPool';
import { PlayerCard } from '../components/PlayerCard';
import {
  fetchPublishedMatchdayPlayerScores,
  type PlayerAggregateStats,
} from '../lib/publishedScoringQueries';

type PlayerSort = 'total' | 'gw' | 'price' | 'name';

export function PlayersPage() {
  const { players: pool, loading, error } = usePlayerPool();
  const [q, setQ] = useState('');
  const [pos, setPos] = useState('ALL');
  const [club, setClub] = useState('ALL');
  const [sortBy, setSortBy] = useState<PlayerSort>('total');
  const [statsByPlayer, setStatsByPlayer] = useState<Record<string, PlayerAggregateStats>>({});

  useEffect(() => {
    if (!db) return;
    let active = true;
    fetchPublishedMatchdayPlayerScores(db)
      .then(({ byPlayer }) => {
        if (active) setStatsByPlayer(byPlayer);
      })
      .catch((err) => {
        console.error('Could not load published player points', err);
      });
    return () => {
      active = false;
    };
  }, []);

  const hasPublishedStats = Object.keys(statsByPlayer).length > 0;

  const filtered = useMemo(() => {
    return pool
      .filter(
        (p) =>
          (pos === 'ALL' || p.position === pos) &&
          (club === 'ALL' || p.club === club) &&
          p.name.toLowerCase().includes(q.toLowerCase()),
      )
      .sort((a, b) => {
        const sa = statsByPlayer[a.id];
        const sb = statsByPlayer[b.id];
        if (sortBy === 'total' && hasPublishedStats) {
          const diff = (sb?.totalPoints ?? 0) - (sa?.totalPoints ?? 0);
          if (diff !== 0) return diff;
        }
        if (sortBy === 'gw' && hasPublishedStats) {
          const diff = (sb?.latestGwPoints ?? 0) - (sa?.latestGwPoints ?? 0);
          if (diff !== 0) return diff;
        }
        if (sortBy === 'price') {
          const diff = b.price - a.price;
          if (diff !== 0) return diff;
        }
        if (sortBy === 'name') {
          return a.name.localeCompare(b.name);
        }
        return b.price - a.price || a.name.localeCompare(b.name);
      });
  }, [club, hasPublishedStats, pool, pos, q, sortBy, statsByPlayer]);

  return (
    <div className="container page">
      <PageTitle
        eyebrow="THE PLAYER POOL"
        title="Find your difference."
        desc="Browse active ISL players, prices, latest gameweek points breakdowns, and cumulative season scores."
      />
      <div className="league-photo-strip player-pool-photo">
        <img src="/images/isl/isl6.jpeg" alt="ISL players celebrate together during a match" />
        <div>
          <span>INDIAN SUPER LEAGUE</span>
          <strong>Find your gameweek heroes.</strong>
        </div>
      </div>
      <div className="filterbar">
        <label className="searchbox">
          <Search size={17} />
          <input placeholder="Search players" value={q} onChange={(e) => setQ(e.target.value)} />
          <kbd>⌘ K</kbd>
        </label>
        <select aria-label="Position filter" value={pos} onChange={(e) => setPos(e.target.value)}>
          <option value="ALL">All positions</option>
          {['GK', 'DEF', 'MID', 'FWD'].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select aria-label="Club filter" value={club} onChange={(e) => setClub(e.target.value)}>
          <option value="ALL">All clubs</option>
          {[...new Set(pool.map((p) => p.club))].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select
          aria-label="Sort players"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as PlayerSort)}
        >
          <option value="total">Sort: Season total pts</option>
          <option value="gw">Sort: Latest GW pts</option>
          <option value="price">Sort: Price</option>
          <option value="name">Sort: Name</option>
        </select>
        <span className="muted result-count">
          {loading ? 'Loading players…' : `${filtered.length} players`}
        </span>
      </div>
      <div className="player-grid">
        {loading ? (
          <div className="empty-player-pool">Loading the official player pool…</div>
        ) : error ? (
          <div className="empty-player-pool" role="status">
            {error}
          </div>
        ) : filtered.length ? (
          filtered.map((p) => (
            <PlayerCard key={p.id} player={p} stats={statsByPlayer[p.id]} />
          ))
        ) : (
          <div className="empty-player-pool">
            <strong>
              {pool.length ? 'No players match these filters' : 'No active players available'}
            </strong>
            <p>
              {pool.length
                ? 'Try another search, position or club.'
                : 'The official player pool will appear here when it has been added.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
