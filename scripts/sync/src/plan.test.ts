import { describe, expect, it, vi } from 'vitest';
import { GoalApiClient } from './api.js';
import { makeCatalogPlan, makeDetailsPlan } from './plan.js';

function response(data: unknown, pagination = { total: 1, limit: 100, offset: 0, hasMore: false }) {
  return new Response(JSON.stringify({ success: true, data, pagination }), {
    status: 200,
    headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '91' },
  });
}

describe('GOAL API import planning', () => {
  it('verifies exact league identity and returned season before mapping catalog rows', async () => {
    const league = {
      id: 'goal-isl-2026',
      name: 'Indian Super League',
      countryName: 'India',
      season: '2026',
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response([league]))
      .mockResolvedValueOnce(response(league))
      .mockResolvedValueOnce(
        response([
          { id: 'club-1', apiId: '501', name: 'Club One', badge: 'https://example.test/club.png' },
        ]),
      )
      .mockResolvedValueOnce(
        response([
          {
            id: 'player-1',
            apiId: '42',
            name: 'A Player',
            type: 'Defenders',
            teamId: 'club-1',
            image: 'https://example.test/player.png',
          },
        ]),
      )
      .mockResolvedValueOnce(
        response([
          {
            id: 'fixture-2026',
            leagueYear: '2026',
            kickoffUtc: '2026-10-23T14:00:00.000Z',
            matchStatus: 'SCHEDULED',
            homeTeamId: 'club-1',
            homeTeamName: 'Club One',
            awayTeamName: 'Club Two',
          },
          { id: 'fixture-2024', leagueYear: '2024', matchStatus: 'FINISHED' },
        ]),
      );

    const client = new GoalApiClient({ apiKey: 'test', fetchImpl, minimumDelayMs: 0 });
    const plan = await makeCatalogPlan(client, 'goal-isl-2026', '2026');
    expect(plan.league).toMatchObject({
      id: 'goal-isl-2026',
      name: 'Indian Super League',
      country: 'India',
      season: '2026',
    });
    expect(plan.teams[0]).toMatchObject({ goalApiId: 'club-1', goalApiExternalId: '501' });
    expect(plan.players[0]).toMatchObject({
      goalApiId: 'player-1',
      position: 'DEF',
      teamName: 'Club One',
    });
    expect(plan.fixtures).toHaveLength(1);
    expect(plan.fixtures[0].goalApiId).toBe('fixture-2026');
    expect(plan.coverage.playerMatchStatistics).toBe(false);
    expect(plan.requestCount).toBe(5);
    expect(plan.estimatedRequests).toBe(5);
  });

  it('rejects an unverified ID before fetching teams or fixtures', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      response([
        {
          id: 'some-other-id',
          name: 'Indian Super League',
          countryName: 'India',
          season: '2026',
        },
      ]),
    );
    const client = new GoalApiClient({ apiKey: 'test', fetchImpl, minimumDelayMs: 0 });
    await expect(makeCatalogPlan(client, 'invented-id', '2026')).rejects.toThrow(
      'exact Indian Super League',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('preserves a season range returned by discovery and includes its fixture years', async () => {
    const league = {
      id: 'goal-isl-range',
      name: 'Indian Super League',
      countryName: 'India',
      season: '2026/2027',
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response([league]))
      .mockResolvedValueOnce(response(league))
      .mockResolvedValueOnce(response([{ id: 'club-1', name: 'Club One' }]))
      .mockResolvedValueOnce(response([{ id: 'player-1', name: 'A Player', teamId: 'club-1' }]))
      .mockResolvedValueOnce(
        response([
          { id: 'fixture-2026', leagueYear: '2026', matchStatus: 'SCHEDULED' },
          { id: 'fixture-2027', leagueYear: '2027', matchStatus: 'SCHEDULED' },
          { id: 'fixture-2025', leagueYear: '2025', matchStatus: 'SCHEDULED' },
        ]),
      );
    const client = new GoalApiClient({ apiKey: 'test', fetchImpl, minimumDelayMs: 0 });

    const plan = await makeCatalogPlan(client, league.id, '2026/2027');

    expect(plan.season).toBe('2026/2027');
    expect(plan.fixtures.map((fixture) => fixture.goalApiId)).toEqual([
      'fixture-2026',
      'fixture-2027',
    ]);
  });

  it('imports details without claiming team-level rows are player performance stats', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response([{ id: 'event-1', type: 'goal', homeScorer: 'Player Name' }]))
      .mockResolvedValueOnce(
        response({
          hasLineups: false,
          home: { startingLineups: [] },
          away: { startingLineups: [] },
        }),
      )
      .mockResolvedValueOnce(
        response({
          hasStatistics: true,
          match: { fullTime: [{ type: 'Ball Possession', home: '55%', away: '45%' }] },
        }),
      );
    const client = new GoalApiClient({ apiKey: 'test', fetchImpl, minimumDelayMs: 0 });
    const plan = await makeDetailsPlan(
      client,
      { id: 'goal-isl-2026', name: 'Indian Super League', country: 'India', season: '2026' },
      '2026',
      [
        {
          documentId: 'gaf_fixture',
          goalApiId: 'fixture-1',
          leagueId: 'goal-isl-2026',
          season: '2026',
          status: 'FINISHED',
        },
      ],
      1,
    );
    expect(plan.details[0]).toMatchObject({
      fixtureId: 'fixture-1',
      eventsAvailable: true,
      lineupsAvailable: false,
      teamStatisticsAvailable: true,
      playerMatchStatisticsAvailable: false,
      imported: true,
    });
    expect(plan.details[0].teamStatistics).toMatchObject({
      match: { fullTime: [{ type: 'Ball Possession' }] },
    });
    expect(plan.estimatedRequests).toBe(3);
    expect(plan.requestCount).toBe(3);
  });

  it('skips failed detail attempts by default and retries them only when requested', async () => {
    const cached = [
      {
        documentId: 'gaf_fixture',
        goalApiId: 'fixture-failed',
        leagueId: 'goal-isl-2026',
        season: '2026',
        status: 'FINISHED',
        detailsAttempted: true,
        detailsImported: false,
      },
    ];
    const noCalls = vi.fn<typeof fetch>();
    const skipClient = new GoalApiClient({ apiKey: 'test', fetchImpl: noCalls, minimumDelayMs: 0 });
    await expect(
      makeDetailsPlan(
        skipClient,
        { id: 'goal-isl-2026', name: 'Indian Super League', country: 'India' },
        '2026',
        cached,
        1,
      ),
    ).rejects.toThrow('No completed cached fixtures');
    expect(noCalls).not.toHaveBeenCalled();

    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response({ hasLineups: false }))
      .mockResolvedValueOnce(response({ hasStatistics: false, match: { fullTime: [] } }));
    const retryClient = new GoalApiClient({ apiKey: 'test', fetchImpl, minimumDelayMs: 0 });
    const retried = await makeDetailsPlan(
      retryClient,
      { id: 'goal-isl-2026', name: 'Indian Super League', country: 'India' },
      '2026',
      cached,
      1,
      false,
      true,
    );
    expect(retried.details).toHaveLength(1);
    expect(retried.details[0].imported).toBe(true);
  });

  it('flags a non-empty player-stat payload found in the live fixture response for review', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response({ hasLineups: false }))
      .mockResolvedValueOnce(
        response({
          hasStatistics: true,
          match: { fullTime: [] },
          players: { home: [{ id: 'player-one', goals: '1' }], away: [] },
        }),
      );
    const client = new GoalApiClient({ apiKey: 'test', fetchImpl, minimumDelayMs: 0 });
    const plan = await makeDetailsPlan(
      client,
      { id: 'goal-isl-2026', name: 'Indian Super League', country: 'India' },
      '2026',
      [
        {
          documentId: 'gaf_fixture',
          goalApiId: 'fixture-player-stats',
          leagueId: 'goal-isl-2026',
          season: '2026',
          status: 'FINISHED',
        },
      ],
      1,
    );
    expect(plan.coverage.playerMatchStatistics).toBe(true);
    expect(plan.details[0].playerMatchStatisticsAvailable).toBe(true);
    expect(plan.details[0].teamStatistics).toMatchObject({
      players: { home: [{ id: 'player-one', goals: '1' }] },
    });
    expect(plan.details[0]).not.toHaveProperty('playerScores');
  });
});
