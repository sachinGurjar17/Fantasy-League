import { ChevronRight } from 'lucide-react';

export function AdminMatchdays({
  rows,
}: {
  rows: { id: string; number: number; name: string; status: string; published: string }[];
}) {
  return (
    <div className="admin-table">
      <div className="admin-table-head">
        <span>MATCHDAY</span>
        <span>STATUS</span>
        <span>LAST PUBLISHED</span>
        <span />
      </div>
      {rows.map((r) => (
        <div className="admin-row" key={r.id}>
          <b>
            {String(r.number).padStart(2, '0')} <span>{r.name}</span>
          </b>
          <span className={'status ' + r.status}>{r.status}</span>
          <span>{r.published}</span>
          <button aria-label="Manage gameweek">
            <ChevronRight size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
