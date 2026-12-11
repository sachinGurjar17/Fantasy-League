import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { type ManagerTransferState, type Player, type Squad } from '../types';
import { PageTitle } from '../components/PageTitle';
import { PlayerAvatar } from '../components/PlayerAvatar';
import { usePlayerPool } from '../hooks/usePlayerPool';
import { emptySquad, type Session } from '../app/model';
import { MAX_FREE_TRANSFERS } from '../lib/transfers';
import { getCachedOrFetch } from '../lib/clientCache';

const TEAM_SUMMARY_TTL_MS = 5 * 60 * 1000;

export function TeamPage({ session }: { session: Session }) {
  const { players: teamPlayers, loading: playersLoading, error: playersError } = usePlayerPool();
  const [squad, setSquad] = useState<Squad>(emptySquad);
  const [transferState, setTransferState] = useState<ManagerTransferState | null>(null);
  const [loading, setLoading] = useState(Boolean(db && session.user));
  const [hasSavedSquad, setHasSavedSquad] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!db || !session.user) {
      setLoading(false);
      return;
    }
    let active = true;
    const firestore = db;
    const uid = session.user.uid;
    getCachedOrFetch(`squad:user:${uid}:team-summary`, TEAM_SUMMARY_TTL_MS, async () => {
      const [snapshot, transferSnap] = await Promise.all([
        getDoc(doc(firestore, 'squads', uid)),
        getDoc(doc(firestore, 'managerTransferStates', uid)),
      ]);
      return {
        squad: snapshot.exists() ? (snapshot.data() as Squad) : null,
        transferState: transferSnap.exists() ? (transferSnap.data() as ManagerTransferState) : null,
      };
    })
      .then(({ squad: loadedSquad, transferState: loadedTransferState }) => {
        if (!active) return;
        if (loadedSquad) {
          setSquad(loadedSquad);
          setHasSavedSquad(true);
        }
        if (loadedTransferState) {
          setTransferState(loadedTransferState);
        }
      })
      .catch((loadError) => {
        console.error('Could not load the saved squad', loadError);
        if (active) setError('Could not load your saved squad.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [session.user]);

  const playersById = useMemo(
    () => new Map(teamPlayers.map((player) => [player.id, player])),
    [teamPlayers],
  );
  const team = squad.playerIds
    .map((id) => playersById.get(id))
    .filter((player): player is Player => Boolean(player));
  const playerDetailsComplete = team.length === squad.playerIds.length;
  const squadValue = playerDetailsComplete
    ? team.reduce((total, player) => total + player.price, 0)
    : null;
  const dataLoading = loading || playersLoading;
  const pageError = error || playersError;

  return (
    <div className="container page">
      <PageTitle
        eyebrow="YOUR TEAM"
        title={session.profile?.username ? `${session.profile.username}’s team.` : 'Your team.'}
        desc="Your saved players, starting XI and bench."
        action={
          <Link className="button" to="/squad">
            Edit squad <ArrowRight size={16} />
          </Link>
        }
      />
      <div className="league-photo-strip team-photo">
        <img src="/images/isl/isl7.jpeg" alt="Players compete for possession in an ISL match" />
        <div>
          <span>YOUR CLUBS · YOUR STARTING XI</span>
          <strong>Back your team every gameweek.</strong>
        </div>
      </div>
      {hasSavedSquad && !dataLoading && !pageError ? (
        <>
          <div className="team-stats">
            <div>
              <span>SELECTED PLAYERS</span>
              <b>{squad.playerIds.length}</b>
            </div>
            {squadValue !== null && (
              <div>
                <span>SQUAD VALUE</span>
                <b>
                  {squadValue.toFixed(1)} <small>CR</small>
                </b>
              </div>
            )}
            {transferState && (
              <div>
                <span>FREE TRANSFERS</span>
                <b>
                  {transferState.remainingFreeTransfers} <small>/ {MAX_FREE_TRANSFERS}</small>
                </b>
              </div>
            )}
            {transferState && transferState.pointsDeductionInCurrentGw > 0 && (
              <div>
                <span>GW TRANSFER HIT</span>
                <b>
                  −{transferState.pointsDeductionInCurrentGw} <small>PTS</small>
                </b>
              </div>
            )}
          </div>
          <div className="team-section-head">
            <h2>Saved squad</h2>
            <span className="pill">SAVED</span>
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
          {!playerDetailsComplete && (
            <div className="empty-data-state" role="status">
              Some player details are no longer available in the active player pool.
            </div>
          )}
        </>
      ) : dataLoading ? (
        <div className="empty-data-state" role="status">
          Loading your saved squad…
        </div>
      ) : pageError ? (
        <div className="empty-data-state" role="status">
          {pageError}
        </div>
      ) : (
        <div className="empty-data-state team-empty-state">
          <strong>No saved squad yet</strong>
          <span>Choose players from the official pool to build your team.</span>
          <Link className="button" to="/squad">
            Pick your team <ArrowRight size={16} />
          </Link>
        </div>
      )}
    </div>
  );
}
