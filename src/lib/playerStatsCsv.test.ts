import { describe, expect, it } from 'vitest';
import { createCsv, parseCsv, PLAYER_STATS_CSV_COLUMNS } from './playerStatsCsv';

describe('player statistics CSV', () => {
  it('round-trips stable template columns, IDs, escaped names and blank stat cells', () => {
    const row = PLAYER_STATS_CSV_COLUMNS.map((column) => {
      if (column === 'player_id') return 'player-db-id-17';
      if (column === 'fixture_id') return 'fixture-db-id-22';
      if (column === 'player_name') return 'Player, "The Best"';
      if (column === 'team_name') return 'North East United';
      if (column === 'player_position') return 'MID';
      if (column === 'match_date') return '2026-12-05';
      if (column === 'home_team') return 'North East United';
      if (column === 'away_team') return 'Mumbai City';
      return '';
    });
    const output = createCsv(PLAYER_STATS_CSV_COLUMNS, [row]);
    const parsed = parseCsv(output);

    expect(parsed[0]).toEqual(PLAYER_STATS_CSV_COLUMNS);
    expect(parsed[1]).toEqual(row);
    expect(parsed[1][0]).toBe('player-db-id-17');
    expect(parsed[1][1]).toBe('fixture-db-id-22');
    expect(parsed[1][PLAYER_STATS_CSV_COLUMNS.indexOf('minutes')]).toBe('');
  });

  it('keeps multiline quoted cells and reports malformed quoted fields', () => {
    expect(parseCsv('name,note\r\nPlayer,"first line\r\nsecond line"\r\n')).toEqual([
      ['name', 'note'],
      ['Player', 'first line\r\nsecond line'],
    ]);
    expect(() => parseCsv('name,note\nPlayer,"unfinished')).toThrow('unclosed quoted field');
  });
});
