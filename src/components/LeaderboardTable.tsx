import { Link } from 'react-router-dom';
import { Star } from 'lucide-react';

export function LeaderboardTable({
  rows,
}: {
  rows: {
    uid?: string;
    username: string;
    points: number;
    squadSize: number;
    transferDeduction?: number;
    grossPoints?: number;
  }[];
}) {
  return (
    <div className="leader-table">
      <div className="leader-head">
        <span>RANK</span>
        <span>MANAGER</span>
        <span>SQUAD / HITS</span>
        <span>POINTS</span>
      </div>
      {rows.map((r, i) => {
        const hit = r.transferDeduction ?? 0;
        const gross = r.grossPoints ?? r.points + hit;
        return (
          <Link to={`/team/${r.uid ?? r.username}`} className="leader-row" key={r.uid ?? r.username}>
            <b className={'rank ' + (i < 3 ? 'top-rank' : '')}>
              {String(i + 1).padStart(2, '0')}
              {i === 0 && <Star size={12} fill="currentColor" />}
            </b>
            <span className="manager-cell">
              <span className="avatar tiny">{r.username.slice(0, 2).toUpperCase()}</span>
              <b>{r.username}</b>
            </span>
            <span className="team-title">
              {r.squadSize} selected
              {hit > 0 && (
                <small className="leader-hit-pill" title={`Gross ${gross} − ${hit} transfer hit`}>
                  −{hit} hit
                </small>
              )}
            </span>
            <b className={'points' + (r.points < 0 ? ' negative' : '')}>
              <span>
                {r.points}
                <small> pts</small>
              </span>
              {hit > 0 && (
                <small className="points-hit-sub" title={`Gross ${gross} − ${hit} transfer hit`}>
                  {gross} − {hit}
                </small>
              )}
            </b>
          </Link>
        );
      })}
    </div>
  );
}
