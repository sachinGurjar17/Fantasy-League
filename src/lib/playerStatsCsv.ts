export const PLAYER_STATS_CSV_COLUMNS = [
  'player_id',
  'fixture_id',
  'player_name',
  'team_name',
  'player_position',
  'match_date',
  'home_team',
  'away_team',
  'minutes',
  'goals',
  'assists',
  'goals_conceded',
  'saves',
  'penalties_saved',
  'penalties_missed',
  'yellow_cards',
  'red_card_type',
  'own_goals',
  'clearances',
  'blocks',
  'interceptions',
  'tackles',
  'ball_recoveries',
  'bonus_points',
] as const;

export type PlayerStatsCsvColumn = (typeof PLAYER_STATS_CSV_COLUMNS)[number];

function escapeCell(value: unknown): string {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function createCsv(
  columns: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  return [columns, ...rows].map((row) => row.map(escapeCell).join(',')).join('\r\n') + '\r\n';
}

/** Parse an RFC 4180 style CSV while preserving empty cells. */
export function parseCsv(source: string): string[][] {
  const text = source.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
      continue;
    }

    if (character === '"' && cell.length === 0) quoted = true;
    else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      row.push(cell);
      cell = '';
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
    } else {
      cell += character;
    }
  }

  if (quoted) throw new Error('The CSV has an unclosed quoted field.');
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((value) => value.length > 0)) rows.push(row);
  }
  return rows;
}
