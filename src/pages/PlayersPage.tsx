import { useState } from 'react';
import { Search } from 'lucide-react';

import { PageTitle } from '../components/PageTitle';
import { usePlayerPool } from '../hooks/usePlayerPool';
import { PlayerCard } from '../components/PlayerCard';

export function PlayersPage() {
  const { players: pool, loading, error } = usePlayerPool();
  const [q, setQ] = useState('');
  const [pos, setPos] = useState('ALL');
  const [club, setClub] = useState('ALL');
  const filtered = pool.filter(
    (p) =>
      (pos === 'ALL' || p.position === pos) &&
      (club === 'ALL' || p.club === club) &&
      p.name.toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <div className="container page">
      <PageTitle
        eyebrow="THE PLAYER POOL"
        title="Find your difference."
        desc="Browse the active ISL player pool, clubs, positions and prices."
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
          filtered.map((p) => <PlayerCard key={p.id} player={p} />)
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
