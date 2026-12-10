import { Check, Plus } from 'lucide-react';
import type { Player } from '../types';
import { formatPointBreakdown, type PlayerAggregateStats } from '../lib/publishedScoringQueries';
import { PlayerAvatar } from './PlayerAvatar';

type PlayerCardProps = {
  player: Player;
  selected?: boolean;
  onToggle?: () => void;
  stats?: PlayerAggregateStats;
};

export function PlayerCard({ player, selected = false, onToggle, stats }: PlayerCardProps) {
  const breakdownTags = stats?.latestPlayed ? formatPointBreakdown(stats.latestBreakdown) : [];
  return (
    <article className={`player-card${selected ? ' selected' : ''}`}>
      <div className="player-top">
        <PlayerAvatar player={player} className="player-avatar" />
        <span className={`position-badge ${player.position.toLowerCase()}`}>{player.position}</span>
      </div>
      <div className="player-name" title={player.name}>
        {player.name}
      </div>
      <div className="club-name" title={player.club}>
        {player.club}
      </div>
      {stats && (
        <div className="player-card-points">
          <div className="player-card-points-row">
            <span>
              GW {stats.latestGwNumber}: <strong>{stats.latestGwPoints} pts</strong>
            </span>
            <span>
              Total: <strong>{stats.totalPoints} pts</strong>
            </span>
          </div>
          {breakdownTags.length > 0 && (
            <small className="player-card-breakdown" title={breakdownTags.join(' · ')}>
              {breakdownTags.join(' · ')}
            </small>
          )}
        </div>
      )}
      <div className="player-bottom">
        <span>
          {player.price.toFixed(1)}
          <small> CR</small>
        </span>
        {onToggle ? (
          <button
            type="button"
            className={selected ? 'remove-btn' : 'add-btn'}
            onClick={onToggle}
            aria-label={`${selected ? 'Remove' : 'Add'} ${player.name}`}
          >
            {selected ? <Check size={16} /> : <Plus size={16} />}
          </button>
        ) : (
          <span className="availability">
            <span /> {stats?.latestPlayed ? 'Played' : 'Available'}
          </span>
        )}
      </div>
    </article>
  );
}
