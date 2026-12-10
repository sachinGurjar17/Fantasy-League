import { Plus } from 'lucide-react';
import { PlayerAvatar } from '../PlayerAvatar';
import type { Player, Position, Squad } from '../../types';

type PitchViewProps = {
  squad: Squad;
  players: Player[];
  onSwitch: (id: string) => void;
  onAdd: (position: Position) => void;
  swapPlayerId?: string;
  transferMode?: boolean;
  pendingInIds?: Set<string>;
  readOnly?: boolean;
  pointsByPlayerId?: Record<string, number>;
};

const positionRows: Array<{ position: Position; label: string }> = [
  { position: 'FWD', label: 'FORWARDS' },
  { position: 'MID', label: 'MIDFIELDERS' },
  { position: 'DEF', label: 'DEFENDERS' },
  { position: 'GK', label: 'GOALKEEPER' },
];

const preferredFormation: Record<Position, number> = { GK: 1, DEF: 4, MID: 4, FWD: 2 };
const minimumFormation: Record<Position, number> = { GK: 1, DEF: 3, MID: 2, FWD: 1 };
const maximumFormation: Record<Position, number> = { GK: 1, DEF: 5, MID: 5, FWD: 3 };

function getOpenSlots(starters: Player[]) {
  const counts: Record<Position, number> = { GK: 0, DEF: 0, MID: 0, FWD: 0 };
  starters.forEach((player) => counts[player.position]++);
  const open: Record<Position, number> = { GK: 0, DEF: 0, MID: 0, FWD: 0 };
  let remaining = Math.max(0, 11 - starters.length);

  for (const position of ['GK', 'DEF', 'MID', 'FWD'] as Position[]) {
    const slots = Math.min(remaining, Math.max(0, minimumFormation[position] - counts[position]));
    open[position] += slots;
    remaining -= slots;
  }
  for (const position of ['DEF', 'MID', 'FWD'] as Position[]) {
    const slots = Math.min(
      remaining,
      Math.max(0, preferredFormation[position] - counts[position] - open[position]),
    );
    open[position] += slots;
    remaining -= slots;
  }
  for (const position of ['DEF', 'MID', 'FWD'] as Position[]) {
    const slots = Math.min(
      remaining,
      Math.max(0, maximumFormation[position] - counts[position] - open[position]),
    );
    open[position] += slots;
    remaining -= slots;
  }
  return open;
}

export function PitchView({
  squad,
  players,
  onSwitch,
  onAdd,
  swapPlayerId = '',
  transferMode = false,
  pendingInIds,
  readOnly = false,
  pointsByPlayerId,
}: PitchViewProps) {
  const starters = squad.startingXI
    .map((id) => players.find((player) => player.id === id))
    .filter((player): player is Player => Boolean(player));
  const openSlots = getOpenSlots(starters);

  return (
    <section className="team-pitch" aria-label="Starting team pitch">
      <div className="pitch-end pitch-end-top">
        <span>OPPOSITION GOAL</span>
      </div>
      <div className="pitch-marking halfway-marking" />
      <div className="pitch-center-circle" />
      <div className="pitch-box pitch-box-top" />
      <div className="pitch-box pitch-box-bottom" />
      {positionRows.map(({ position, label }) => {
        const playersInLine = starters.filter((player) => player.position === position);
        return (
          <div className={`pitch-line pitch-line-${position.toLowerCase()}`} key={position}>
            <span className="pitch-line-label">{label}</span>
            <div className="pitch-line-players">
              {playersInLine.map((player) => {
                const isPendingIn = pendingInIds?.has(player.id) ?? false;
                const playerPts = pointsByPlayerId?.[player.id];
                const multiplier =
                  player.id === squad.captainId && playerPts !== undefined ? 2 : 1;
                const displayedPts =
                  playerPts !== undefined ? playerPts * multiplier : undefined;
                return (
                  <button
                    type="button"
                    key={player.id}
                    disabled={readOnly}
                    className={`pitch-player${swapPlayerId === player.id ? ' swap-target' : ''}${isPendingIn ? ' transfer-in-highlight' : ''}${readOnly ? ' readonly' : ''}`}
                    onClick={() => {
                      if (!readOnly) onSwitch(player.id);
                    }}
                    title={
                      readOnly
                        ? `${player.name} (${player.club})`
                        : transferMode
                          ? `${player.name}: select to transfer out`
                          : `${player.name}: move to bench`
                    }
                    aria-label={
                      readOnly
                        ? `${player.name}, ${player.position}`
                        : transferMode
                          ? `${player.name}, ${player.position}. Select to replace`
                          : `${player.name}, ${player.position}. Move to bench`
                    }
                    aria-pressed={readOnly ? undefined : swapPlayerId === player.id}
                  >
                    <PlayerAvatar player={player} className="pitch-player-avatar" />
                    {player.id === squad.captainId && <span className="captain-marker">C</span>}
                    {player.id === squad.viceCaptainId && <span className="vice-marker">V</span>}
                    {isPendingIn && <span className="transfer-new-badge">IN</span>}
                    <span className="pitch-player-name">{player.name.split(' ').slice(-1)[0]}</span>
                    <span className="pitch-player-price">
                      {displayedPts !== undefined ? `${displayedPts} pts` : player.price.toFixed(1)}
                    </span>
                    {!readOnly && (
                      <span className="pitch-player-action">
                        {transferMode ? (isPendingIn ? 'Pending IN' : 'Replace') : 'Move to bench'}
                      </span>
                    )}
                  </button>
                );
              })}
              {!readOnly && Array.from({ length: openSlots[position] }, (_, index) => (
                <button
                  type="button"
                  key={`${position}-empty-${index}`}
                  className="pitch-empty-slot"
                  onClick={() => onAdd(position)}
                  aria-label={`Choose ${position.toLowerCase()} for the starting XI`}
                >
                  <span>
                    <Plus size={15} />
                  </span>
                  <small>Choose player</small>
                </button>
              ))}
            </div>
          </div>
        );
      })}
      <div className="pitch-end pitch-end-bottom">
        <span>YOUR GOAL</span>
      </div>
    </section>
  );
}
