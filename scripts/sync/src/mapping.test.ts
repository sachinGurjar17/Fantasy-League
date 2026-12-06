import { describe, expect, it } from 'vitest';
import {
  isCompletedFixture,
  mapFixture,
  mapPlayer,
  mapPosition,
  mapTeam,
  stableDocumentId,
} from './mapping.js';

describe('GOAL API data mapping', () => {
  it('maps only documented position categories', () => {
    expect(mapPosition('Goalkeepers')).toBe('GK');
    expect(mapPosition('Defenders')).toBe('DEF');
    expect(mapPosition('Midfielders')).toBe('MID');
    expect(mapPosition('Forwards')).toBe('FWD');
    expect(mapPosition('Wing Back')).toBeUndefined();
  });

  it('maps GOAL API team and player IDs while keeping season aggregates separate', () => {
    const team = mapTeam({
      id: 'team-stable-id',
      apiId: '27',
      name: 'Mumbai City',
      badge: 'https://example.test/badge.png',
    });
    expect(team).toMatchObject({ goalApiId: 'team-stable-id', goalApiExternalId: '27' });
    const player = mapPlayer(
      {
        id: 'player-stable-id',
        apiId: '45',
        name: 'Player Example',
        image: 'https://example.test/player.png',
        type: 'Forwards',
        teamId: 'team-stable-id',
        goals: '4',
      },
      new Map([[team!.goalApiId, team!]]),
    );
    expect(player).toMatchObject({
      goalApiId: 'player-stable-id',
      teamName: 'Mumbai City',
      position: 'FWD',
      aggregateStatistics: { goals: '4' },
    });
    expect(player).not.toHaveProperty('basePoints');
  });

  it('maps a fixture result and does not invent missing goal values', () => {
    expect(
      mapFixture(
        {
          id: 'fixture-stable-id',
          apiId: '50001',
          leagueYear: '2026',
          kickoffUtc: '2026-10-23T14:00:00.000Z',
          matchStatus: 'FINISHED',
          homeTeamId: 'home-id',
          homeTeamName: 'Home',
          awayTeamId: 'away-id',
          awayTeamName: 'Away',
          homeTeamScore: '2',
          awayTeamScore: null,
        },
        'isl-league-id',
        '2026',
      ),
    ).toMatchObject({
      goalApiId: 'fixture-stable-id',
      leagueId: 'isl-league-id',
      season: '2026',
      homeGoals: 2,
      awayGoals: undefined,
      awayTeamName: 'Away',
    });
    expect(
      mapFixture({ id: 'wrong-season', leagueYear: '2024' }, 'isl-league-id', '2026'),
    ).toBeUndefined();
    expect(
      mapFixture({ id: 'range-season', leagueYear: '2027' }, 'isl-league-id', '2026/2027'),
    ).toMatchObject({ season: '2026/2027' });
  });

  it('uses deterministic IDs and understands provider match statuses', () => {
    expect(stableDocumentId('gap', 'stable-player')).toBe('gap_stable-player');
    expect(isCompletedFixture('AFTER_ET')).toBe(true);
    expect(isCompletedFixture('SCHEDULED')).toBe(false);
  });
});
