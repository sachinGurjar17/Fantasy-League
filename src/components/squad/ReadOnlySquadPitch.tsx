import { useMemo } from 'react';
import { PlayerAvatar } from '../PlayerAvatar';
import { PitchView } from './PitchView';
import type { Player, Position, Squad } from '../../types';

type ReadOnlySquadPitchProps = {
  squad: Squad;
  players: Player[];
  pointsByPlayerId?: Record<string, number>;
  showMetaStrip?: boolean;
};

export function ReadOnlySquadPitch({
  squad,
  players,
  pointsByPlayerId,
  showMetaStrip = false,
}: ReadOnlySquadPitchProps) {
  const playersById = useMemo(
    () => new Map(players.map((player) => [player.id, player])),
    [players],
  );

  const starterSet = useMemo(() => new Set(squad.startingXI), [squad.startingXI]);

  const benchIds = useMemo(() => {
    if (Array.isArray(squad.benchPlayerIds) && squad.benchPlayerIds.length > 0) {
      return squad.benchPlayerIds;
    }
    return squad.playerIds.filter((id) => !starterSet.has(id));
  }, [squad.benchPlayerIds, squad.playerIds, starterSet]);

  const { formationLabel, captain, viceCaptain } = useMemo(() => {
    const counts: Record<Position, number> = { GK: 0, DEF: 0, MID: 0, FWD: 0 };
    for (const id of squad.startingXI) {
      const player = playersById.get(id);
      if (player) counts[player.position] += 1;
    }
    return {
      formationLabel: `${counts.GK}-${counts.DEF}-${counts.MID}-${counts.FWD}`,
      captain: squad.captainId ? playersById.get(squad.captainId) : undefined,
      viceCaptain: squad.viceCaptainId ? playersById.get(squad.viceCaptainId) : undefined,
    };
  }, [squad.startingXI, squad.captainId, squad.viceCaptainId, playersById]);

  return (
    <div className="readonly-squad-pitch">
      {showMetaStrip && (
        <div className="readonly-pitch-meta">
          <div className="readonly-meta-chip">
            <span>FORMATION</span>
            <strong>{formationLabel}</strong>
          </div>
          <div className="readonly-meta-chip">
            <span>CAPTAIN (2×)</span>
            <strong>{captain ? `${captain.name} (${captain.club})` : 'Not set'}</strong>
          </div>
          <div className="readonly-meta-chip">
            <span>VICE-CAPTAIN</span>
            <strong>
              {viceCaptain ? `${viceCaptain.name} (${viceCaptain.club})` : 'Not set'}
            </strong>
          </div>
        </div>
      )}

      <PitchView
        squad={squad}
        players={players}
        onSwitch={() => {}}
        onAdd={() => {}}
        readOnly
        pointsByPlayerId={pointsByPlayerId}
      />

      <section className="bench-panel">
        <div className="bench-panel-heading">
          <div>
            <span className="section-kicker">SUBSTITUTES</span>
            <h3>
              Bench <span>{benchIds.length}/4</span>
            </h3>
          </div>
          <p>Substitutes auto-enter in order if a starter plays 0 minutes.</p>
        </div>
        <div className="bench-cards">
          {benchIds.map((id, index) => {
            const player = playersById.get(id);
            if (!player) return null;
            const pts = pointsByPlayerId?.[id];
            return (
              <div className="bench-slot" key={id}>
                <div className="bench-player-card readonly">
                  <span className="bench-order">{index + 1}</span>
                  <span className={`position-badge ${player.position.toLowerCase()}`}>
                    {player.position}
                  </span>
                  <PlayerAvatar player={player} className="bench-player-avatar" />
                  <span className="bench-player-info">
                    <strong>{player.name}</strong>
                    <small>{player.club}</small>
                  </span>
                  <span className="bench-player-price">
                    {pts !== undefined ? `${pts} pts` : `${player.price.toFixed(1)}`}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
