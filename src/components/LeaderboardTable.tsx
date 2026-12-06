import { Link } from 'react-router-dom';
import { Star } from 'lucide-react';

export function LeaderboardTable({
  rows,
}: {
  rows: { uid?: string; username: string; points: number; squadSize: number }[];
}) {
  return (
    <div className="leader-table">
      <div className="leader-head">
        <span>RANK</span>
        <span>MANAGER</span>
        <span>PLAYERS</span>
        <span>POINTS</span>
      </div>
      {rows.map((r, i) => (
        <Link to={`/team/${r.uid ?? r.username}`} className="leader-row" key={r.uid ?? r.username}>
          <b className={'rank ' + (i < 3 ? 'top-rank' : '')}>
            {String(i + 1).padStart(2, '0')}
            {i === 0 && <Star size={12} fill="currentColor" />}
          </b>
          <span className="manager-cell">
            <span className="avatar tiny">{r.username.slice(0, 2).toUpperCase()}</span>
            <b>{r.username}</b>
          </span>
          <span className="team-title">{r.squadSize} selected</span>
          <b className="points">
            {r.points}
            <small> pts</small>
          </b>
        </Link>
      ))}
    </div>
  );
}
