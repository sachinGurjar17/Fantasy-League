import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { PageTitle } from '../components/PageTitle';
import { PlayerAvatar } from '../components/PlayerAvatar';
import { usePlayerPool } from '../hooks/usePlayerPool';
import { type Player, type Squad } from '../types';

export function PublicTeam() {
  const { uid = '' } = useParams();
  const { players, loading: playersLoading, error: playersError } = usePlayerPool();
  const [squad, setSquad] = useState<(Squad & { username?: string }) | null>(null);
  const [loading, setLoading] = useState(Boolean(db));
  const [error, setError] = useState('');

  useEffect(() => {
    if (!db || !uid) {
      setLoading(false);
      return;
    }
    const firestore = db;
    let active = true;
    async function loadSquad() {
      try {
        const usernameSnapshot = await getDoc(doc(firestore, 'usernames', uid));
        const ownerId = usernameSnapshot.exists() ? String(usernameSnapshot.data().uid ?? '') : uid;
        const squadSnapshot = await getDoc(doc(firestore, 'squads', ownerId));
        if (!active) return;
        if (squadSnapshot.exists() && squadSnapshot.data().published === true) {
          setSquad(squadSnapshot.data() as Squad & { username?: string });
        }
      } catch (loadError) {
        console.error('Could not load the public squad', loadError);
        if (active) setError('Could not load this team.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void loadSquad();
    return () => {
      active = false;
    };
  }, [uid]);

  const playersById = useMemo(
    () => new Map(players.map((player) => [player.id, player])),
    [players],
  );
  const team = (squad?.playerIds ?? [])
    .map((id) => playersById.get(id))
    .filter((player): player is Player => Boolean(player));
  const pageError = error || playersError;
  const dataLoading = loading || playersLoading;

  return (
    <div className="container page">
      <Link className="back-link" to="/leaderboard">
        <ArrowLeft size={15} /> Leaderboard
      </Link>
      <PageTitle
        eyebrow="PUBLIC TEAM"
        title={squad?.username ? `${squad.username}’s team.` : 'Team details.'}
        desc="Published squad selections from the league."
      />
      {dataLoading ? (
        <div className="empty-data-state" role="status">
          Loading published team…
        </div>
      ) : pageError ? (
        <div className="empty-data-state" role="status">
          {pageError}
        </div>
      ) : squad ? (
        <>
          <div className="team-section-head">
            <h2>Saved squad</h2>
            <span className="pill">PUBLISHED</span>
          </div>
          <div className="team-roster">
            {team.map((player) => (
              <div className="team-player" key={player.id}>
                <PlayerAvatar player={player} className="player-avatar" />
                <span className="pos-badge">{player.position}</span>
                <b>{player.name}</b>
                <small>{player.club}</small>
                <strong>
                  {player.price.toFixed(1)} <i>CR</i>
                </strong>
                {player.id === squad.captainId && <em>C</em>}
                {player.id === squad.viceCaptainId && <em className="vice">VC</em>}
                <span
                  className={'xi-tag ' + (!squad.startingXI.includes(player.id) ? 'bench' : '')}
                >
                  {squad.startingXI.includes(player.id) ? 'STARTING XI' : 'BENCH'}
                </span>
              </div>
            ))}
          </div>
          {team.length < squad.playerIds.length && (
            <div className="empty-data-state" role="status">
              Some player profiles in this squad are no longer available in the active player pool.
            </div>
          )}
        </>
      ) : (
        <div className="empty-data-state team-empty-state">
          <strong>No published team is available</strong>
          <span>This manager has not published a squad.</span>
          <Link className="button secondary" to="/leaderboard">
            Back to leaderboard <ArrowRight size={16} />
          </Link>
        </div>
      )}
    </div>
  );
}
