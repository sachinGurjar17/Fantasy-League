import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { Player } from '../types';
import {
  formatPointBreakdown,
  type PlayerAggregateStats,
  type PublishedPlayerScore,
} from '../lib/publishedScoringQueries';
import { PlayerAvatar } from './PlayerAvatar';

/** Displays published per-player gameweek points, event breakdowns, and season totals. */
export function PlayerGameweekPointsTable({
  players,
  matchdayScores,
  playerTotalsById,
  matchdayLabel,
}: {
  players: Player[];
  matchdayScores: Record<string, PublishedPlayerScore>;
  playerTotalsById: Record<string, PlayerAggregateStats>;
  matchdayLabel: string;
}) {
  const [search, setSearch] = useState('');
  const [pos, setPos] = useState('ALL');
  const [onlyPlayed, setOnlyPlayed] = useState(true);

  const rows = useMemo(() => {
    return players
      .filter((p) => {
        const entry = matchdayScores[p.id];
        if (onlyPlayed && !entry?.played) return false;
        if (pos !== 'ALL' && p.position !== pos) return false;
        return p.name.toLowerCase().includes(search.toLowerCase());
      })
      .map((p) => {
        const entry = matchdayScores[p.id];
        const agg = playerTotalsById[p.id];
        return {
          player: p,
          gwPoints: entry?.points ?? 0,
          played: entry?.played ?? false,
          breakdown: entry?.breakdown,
          seasonTotal: agg?.totalPoints ?? entry?.points ?? 0,
        };
      })
      .sort((a, b) => b.gwPoints - a.gwPoints || b.seasonTotal - a.seasonTotal || a.player.name.localeCompare(b.player.name));
  }, [matchdayScores, onlyPlayed, playerTotalsById, players, pos, search]);

  return (
    <div className="gw-player-points-section">
      <div className="gw-player-points-toolbar">
        <label className="searchbox">
          <Search size={15} />
          <input
            placeholder={`Search players in ${matchdayLabel}`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select aria-label="Filter position" value={pos} onChange={(e) => setPos(e.target.value)}>
          <option value="ALL">All positions</option>
          {['GK', 'DEF', 'MID', 'FWD'].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <label className="played-check">
          <input
            type="checkbox"
            checked={onlyPlayed}
            onChange={(e) => setOnlyPlayed(e.target.checked)}
          />{' '}
          Played only
        </label>
      </div>

      {!rows.length ? (
        <div className="empty-data-state" role="status">
          No published player scores match this filter for {matchdayLabel}.
        </div>
      ) : (
        <div className="gw-player-points-table">
          <div className="gw-player-points-head">
            <span>PLAYER &amp; {matchdayLabel.toUpperCase()} BREAKDOWN</span>
            <span>POS</span>
            <span>GW PTS</span>
            <span>SEASON TOTAL</span>
          </div>
          {rows.map(({ player, gwPoints, played, breakdown, seasonTotal }) => {
            const tags = formatPointBreakdown(breakdown);
            return (
              <div className="gw-player-points-row" key={player.id}>
                <span className="gw-player-main">
                  <PlayerAvatar player={player} className="tiny" />
                  <span>
                    <strong>{player.name}</strong>
                    <small className="gw-player-club">{player.club}</small>
                    <small className="gw-player-breakdown">
                      {tags.length
                        ? tags.join(' · ')
                        : played
                          ? 'Played (0 net event pts)'
                          : 'Did not play'}
                    </small>
                  </span>
                </span>
                <span className={`position-badge ${player.position.toLowerCase()}`}>
                  {player.position}
                </span>
                <b className="gw-pts-value">
                  {gwPoints}
                  <small> pts</small>
                </b>
                <b className="season-pts-value">
                  {seasonTotal}
                  <small> pts</small>
                </b>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
