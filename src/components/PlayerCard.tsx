import { Check, Plus } from 'lucide-react';
import type { Player } from '../types';
import { PlayerAvatar } from './PlayerAvatar';

type PlayerCardProps = {
  player: Player;
  selected?: boolean;
  onToggle?: () => void;
};

export function PlayerCard({ player, selected = false, onToggle }: PlayerCardProps) {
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
            <span /> Available
          </span>
        )}
      </div>
    </article>
  );
}
