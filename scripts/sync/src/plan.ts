import {
  defaultCoverage,
  GoalApiClient,
  discoverLeagues,
  normalizeFixtureRows,
  normalizePlayerRows,
  normalizeTeamRows,
  type ApiFailure,
  type ImportPlan,
  type QuotaState,
} from './api.js';
import {
  isCompletedFixture,
  normalizeSeasonLabel,
  seasonMatches,
  type ApiFixtureRecord,
  type ApiTeamRecord,
} from './mapping.js';
import { isRecord } from './mapping.js';
import { makeOfficialIslSquads } from './officialIsl.js';

function exactLeague(row: Awaited<ReturnType<typeof discoverLeagues>>[number], id: string) {
  return (
    row.id === id &&
    row.name.trim().toLowerCase() === 'indian super league' &&
    row.country?.trim().toLowerCase() === 'india'
  );
}

function planBase(input: {
  scope: ImportPlan['scope'];
  league: ImportPlan['league'];
  season: string;
  quota: QuotaState;
  requestCount: number;
}): ImportPlan {
  return {
    formatVersion: 2,
    provider: 'goal-api',
    scope: input.scope,
    createdAt: new Date().toISOString(),
    league: input.league,
    season: input.season,
    coverage: defaultCoverage(),
    teams: [],
    players: [],
    fixtures: [],
    details: [],
    failures: [],
    quota: { ...input.quota },
    requestCount: input.requestCount,
    estimatedRequests: input.requestCount,
  };
}

async function verifySelectedLeague(client: GoalApiClient, leagueId: string, season: string) {
  if (!leagueId.trim()) throw new Error('Use the league ID returned by GOAL API discovery.');
  const normalizedSeason = normalizeSeasonLabel(season);
  if (!normalizedSeason)
    throw new Error('Season must match a year or year range shown by GOAL API discovery.');

  const discoveredRows = await discoverLeagues(client);
  const selected = discoveredRows.find((row) => exactLeague(row, leagueId));
  if (!selected)
    throw new Error(
      `League ID ${leagueId} was not returned as the exact Indian Super League / India entry. Run discover and select a live result.`,
    );
  if (!selected.season || normalizeSeasonLabel(selected.season) !== normalizedSeason)
    throw new Error(
      `Season ${season} does not exactly match the selected league entry returned by GOAL API discovery (${selected.season ?? 'season not reported'}). Use the exact season label.`,
    );
  const direct = await client.getOne<unknown>(`leagues/${encodeURIComponent(leagueId)}`);
  if (!isRecord(direct)) throw new Error('GOAL API league detail response was not an object.');
  const directId = typeof direct.id === 'string' ? direct.id : '';
  const directName = typeof direct.name === 'string' ? direct.name : '';
  const directCountry =
    typeof direct.countryName === 'string'
      ? direct.countryName
      : isRecord(direct.country) && typeof direct.country.name === 'string'
        ? direct.country.name
        : '';
  const directSeason =
    typeof direct.season === 'string' || typeof direct.season === 'number'
      ? String(direct.season)
      : selected.season;
  if (
    directId !== leagueId ||
    directName.trim().toLowerCase() !== 'indian super league' ||
    directCountry.trim().toLowerCase() !== 'india' ||
    normalizeSeasonLabel(directSeason) !== normalizedSeason
  )
    throw new Error(
      'Direct league response did not verify the exact Indian Super League in India and the selected season.',
    );
  return {
    id: leagueId,
    name: directName,
    country: directCountry,
    season: directSeason,
  };
}

export async function makeCatalogPlan(
  client: GoalApiClient,
  leagueId: string,
  season: string,
): Promise<ImportPlan> {
  const league = await verifySelectedLeague(client, leagueId, season);
  const teamsRows = await client.getAllPages<unknown>(
    `leagues/${encodeURIComponent(leagueId)}/teams`,
  );
  const teamsById = new Map(normalizeTeamRows(teamsRows).map((team) => [team.goalApiId, team]));
  const teams = [...teamsById.values()];
  if (!teams.length)
    throw new Error(
      'GOAL API returned no teams for the verified league. No import plan was created.',
    );

  const teamById = new Map<string, ApiTeamRecord>(teams.map((team) => [team.goalApiId, team]));
  const failures: ApiFailure[] = [];

  const allFixtureRows = await client.getAllPages<unknown>(
    `leagues/${encodeURIComponent(leagueId)}/fixtures`,
  );
  const fixtureRows = allFixtureRows.filter((value) => {
    if (!isRecord(value)) return false;
    const year = value.leagueYear;
    if (typeof year === 'string' || typeof year === 'number')
      return seasonMatches(String(year), season);
    return true;
  });
  const fixturesById = new Map(
    normalizeFixtureRows(fixtureRows, leagueId, season).map((fixture) => [
      fixture.goalApiId,
      fixture,
    ]),
  );
  const fixtures = [...fixturesById.values()];
  if (!fixtures.length)
    failures.push({
      operation: 'fixtures',
      message:
        fixtureRows.length === 0
          ? `No fixtures were returned for the selected ${season} season. Check this league ID and season in GOAL API before importing.`
          : 'Fixture rows were returned but none had a stable fixture ID; they were skipped.',
    });

  const participantIds = new Set(
    fixtures.flatMap((fixture) => [fixture.homeTeamId, fixture.awayTeamId].filter(Boolean)),
  );
  const participatingTeams = teams.filter((team) => participantIds.has(team.goalApiId));
  const playerRowsByTeam = new Map<string, ReturnType<typeof normalizePlayerRows>>();
  for (const team of participatingTeams) {
    try {
      const squad = await client.getAllPages<unknown>(
        `teams/${encodeURIComponent(team.goalApiId)}/players`,
      );
      const scopedRows = squad.map((player) =>
        isRecord(player) ? { ...player, teamId: team.goalApiId } : player,
      );
      playerRowsByTeam.set(team.goalApiId, normalizePlayerRows(scopedRows, teamById));
      if (!squad.length)
        failures.push({
          operation: `squad ${team.name}`,
          message:
            'The squad endpoint returned no player rows; official ISL profiles will fill the roster.',
        });
    } catch (error) {
      playerRowsByTeam.set(team.goalApiId, []);
      failures.push({
        operation: `squad ${team.name}`,
        message: `${error instanceof Error ? error.message : String(error)} Official ISL profiles will fill the roster.`,
      });
    }
  }
  const officialSquads = await makeOfficialIslSquads(participatingTeams, playerRowsByTeam);
  const players = officialSquads.flatMap((squad) => squad.players);

  const plan = planBase({
    scope: 'catalog',
    league,
    season,
    quota: client.quota,
    requestCount: client.requestCount,
  });
  plan.teams = participatingTeams;
  plan.players = players;
  plan.fixtures = fixtures;
  plan.failures = failures;
  plan.estimatedRequests = client.requestCount;
  return plan;
}

export type CachedFixture = ApiFixtureRecord & {
  documentId: string;
  detailsImported?: boolean;
  detailsAttempted?: boolean;
};

export async function makeDetailsPlan(
  client: GoalApiClient,
  league: ImportPlan['league'],
  season: string,
  cachedFixtures: CachedFixture[],
  fixtureLimit: number,
  force = false,
  retryFailed = false,
): Promise<ImportPlan> {
  if (!Number.isInteger(fixtureLimit) || fixtureLimit < 1 || fixtureLimit > 100)
    throw new Error('Use a detail fixture limit from 1 to 100 to control daily API requests.');
  const eligible = cachedFixtures
    .filter(
      (fixture) =>
        isCompletedFixture(fixture.status) &&
        (force ||
          (retryFailed
            ? fixture.detailsAttempted && !fixture.detailsImported
            : !fixture.detailsAttempted)),
    )
    .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))
    .slice(0, fixtureLimit);
  const importableCount = Math.floor(client.availableRequestSlots / 3);
  const selected = eligible.slice(0, importableCount);
  if (!selected.length)
    throw new Error(
      'No completed cached fixtures can be detailed within the remaining local/API request budget. Check quota, or run and apply a catalog sync first if there are no cached fixtures.',
    );

  const failures: ApiFailure[] = [];
  if (selected.length < eligible.length)
    failures.push({
      operation: 'detail batch size',
      message: `Requested up to ${fixtureLimit} fixtures, but only ${selected.length} fit within the remaining request budget. Preview and apply this batch, then repeat later.`,
    });
  const details: ImportPlan['details'] = [];
  for (const fixture of selected) {
    const detail: ImportPlan['details'][number] = {
      fixtureId: fixture.goalApiId,
      events: [],
      lineups: null,
      teamStatistics: null,
      eventsAvailable: false,
      lineupsAvailable: false,
      teamStatisticsAvailable: false,
      playerMatchStatisticsAvailable: false,
      imported: false,
    };
    const operations: Array<{
      key: 'events' | 'lineups' | 'statistics';
      path: string;
      run: () => Promise<unknown>;
    }> = [
      {
        key: 'events',
        path: `fixtures/${encodeURIComponent(fixture.goalApiId)}/events`,
        run: async () =>
          (
            await client.getPage<unknown>(
              `fixtures/${encodeURIComponent(fixture.goalApiId)}/events`,
              {},
            )
          ).rows,
      },
      {
        key: 'lineups',
        path: `fixtures/${encodeURIComponent(fixture.goalApiId)}/lineups`,
        run: () =>
          client.getOne<unknown>(`fixtures/${encodeURIComponent(fixture.goalApiId)}/lineups`),
      },
      {
        key: 'statistics',
        path: `fixtures/${encodeURIComponent(fixture.goalApiId)}/statistics`,
        run: () =>
          client.getOne<unknown>(`fixtures/${encodeURIComponent(fixture.goalApiId)}/statistics`),
      },
    ];
    let allRequestsSucceeded = true;
    for (const operation of operations) {
      try {
        const value = await operation.run();
        if (operation.key === 'events') {
          detail.events = Array.isArray(value) ? value.filter(isRecord) : [];
          detail.eventsAvailable = true;
        } else if (operation.key === 'lineups') {
          detail.lineups = isRecord(value) ? value : null;
          detail.lineupsAvailable = isRecord(value) && value.hasLineups === true;
        } else {
          detail.teamStatistics = isRecord(value) ? value : null;
          const match = isRecord(detail.teamStatistics?.match) ? detail.teamStatistics.match : {};
          detail.teamStatisticsAvailable =
            detail.teamStatistics?.hasStatistics === true ||
            (Array.isArray(match.fullTime) && match.fullTime.length > 0);
          const players = isRecord(detail.teamStatistics?.players)
            ? detail.teamStatistics.players
            : {};
          detail.playerMatchStatisticsAvailable =
            (Array.isArray(players.home) && players.home.length > 0) ||
            (Array.isArray(players.away) && players.away.length > 0);
        }
      } catch (error) {
        allRequestsSucceeded = false;
        failures.push({
          operation: operation.path,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    detail.imported = allRequestsSucceeded;
    details.push(detail);
  }

  const plan = planBase({
    scope: 'details',
    league,
    season,
    quota: client.quota,
    requestCount: client.requestCount,
  });
  plan.details = details;
  plan.coverage.playerMatchStatistics = details.some(
    (detail) => detail.playerMatchStatisticsAvailable,
  );
  plan.failures = failures;
  plan.estimatedRequests = selected.length * 3;
  return plan;
}
