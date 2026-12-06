export type FantasyPosition = 'GK' | 'DEF' | 'MID' | 'FWD';

export type ApiCoverage = {
  teams: boolean;
  players: boolean;
  fixtures: boolean;
  events: boolean;
  lineups: boolean;
  teamStatistics: boolean;
  playerMatchStatistics: boolean;
};

export type ApiPlayerRecord = {
  goalApiId?: string;
  goalApiExternalId?: string;
  officialIslId?: string;
  identityAliases?: string[];
  playerSource?: 'goal-api' | 'indian-super-league';
  name: string;
  imageUrl?: string;
  age?: number;
  nationality?: string;
  shirtNumber?: number;
  position?: FantasyPosition;
  sourcePosition?: string;
  teamId?: string;
  teamName?: string;
  aggregateStatistics: Record<string, unknown>;
};

export type ApiTeamRecord = {
  goalApiId: string;
  goalApiExternalId?: string;
  name: string;
  country?: string;
  logoUrl?: string;
  venueName?: string;
  venueCity?: string;
};

export type ApiFixtureRecord = {
  goalApiId: string;
  goalApiExternalId?: string;
  date?: string;
  status?: string;
  statusLong?: string;
  leagueId: string;
  season: string;
  round?: string;
  venue?: string;
  homeTeamId?: string;
  homeTeamName?: string;
  awayTeamId?: string;
  awayTeamName?: string;
  homeGoals?: number;
  awayGoals?: number;
  homeBadge?: string;
  awayBadge?: string;
};

type Dict = Record<string, unknown>;

function object(value: unknown): Dict {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Dict) : {};
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function identifier(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
}

function numeric(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value)))
    return Number(value);
  return undefined;
}

export function mapPosition(value: unknown): FantasyPosition | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized.includes('goalkeeper')) return 'GK';
  if (normalized.includes('defender')) return 'DEF';
  if (normalized.includes('midfielder')) return 'MID';
  if (normalized.includes('forward')) return 'FWD';
  return undefined;
}

export function mapTeam(value: unknown): ApiTeamRecord | undefined {
  const team = object(value);
  const id = identifier(team.id);
  const name = string(team.name);
  if (!id || !name) return undefined;
  return {
    goalApiId: id,
    goalApiExternalId: identifier(team.apiId),
    name,
    country: string(team.country),
    logoUrl: string(team.badge),
    venueName: string(team.venueName),
    venueCity: string(team.venueCity),
  };
}

export function mapPlayer(
  value: unknown,
  teamById: Map<string, ApiTeamRecord>,
): ApiPlayerRecord | undefined {
  const player = object(value);
  const id = identifier(player.id);
  const name = string(player.name);
  if (!id || !name) return undefined;
  const teamId = identifier(player.teamId);
  const team = teamId ? teamById.get(teamId) : undefined;
  const aggregateStatistics: Record<string, unknown> = {};
  for (const key of [
    'matchPlayed',
    'minutes',
    'goals',
    'assists',
    'yellowCards',
    'redCards',
    'rating',
    'saves',
    'tackles',
    'shotsTotal',
    'keyPasses',
    'passes',
    'interceptions',
    'duelsWon',
    'dribbleSucc',
  ]) {
    if (key in player) aggregateStatistics[key] = player[key];
  }
  const sourcePosition = string(player.type);
  return {
    goalApiId: id,
    goalApiExternalId: identifier(player.apiId),
    name,
    imageUrl: string(player.image),
    age: numeric(player.age),
    nationality: string(player.country),
    shirtNumber: numeric(player.number),
    position: mapPosition(sourcePosition),
    sourcePosition,
    teamId,
    teamName: team?.name,
    aggregateStatistics,
  };
}

export function mapFixture(
  value: unknown,
  leagueId: string,
  season: string,
): ApiFixtureRecord | undefined {
  const fixture = object(value);
  const id = identifier(fixture.id);
  if (!id) return undefined;
  const home = object(fixture.homeTeam);
  const away = object(fixture.awayTeam);
  const homeTeamId = identifier(fixture.homeTeamId) ?? identifier(home.id);
  const awayTeamId = identifier(fixture.awayTeamId) ?? identifier(away.id);
  const homeTeamName = string(fixture.homeTeamName) ?? string(home.name);
  const awayTeamName = string(fixture.awayTeamName) ?? string(away.name);
  const fixtureSeason = identifier(fixture.leagueYear);
  if (fixtureSeason && !seasonMatches(fixtureSeason, season)) return undefined;
  const status = string(fixture.matchStatus);
  return {
    goalApiId: id,
    goalApiExternalId: identifier(fixture.apiId),
    date: string(fixture.kickoffUtc) ?? string(fixture.matchDate) ?? string(fixture.matchTime),
    status,
    statusLong: status,
    leagueId,
    season,
    round: string(fixture.matchRound),
    venue: string(fixture.matchStadium),
    homeTeamId,
    homeTeamName,
    awayTeamId,
    awayTeamName,
    homeGoals: numeric(fixture.homeTeamScore ?? fixture.homeTeamFtScore),
    awayGoals: numeric(fixture.awayTeamScore ?? fixture.awayTeamFtScore),
    homeBadge: string(fixture.homeTeamBadge) ?? string(home.badge),
    awayBadge: string(fixture.awayTeamBadge) ?? string(away.badge),
  };
}

export function normalizeSeasonLabel(value: string): string | undefined {
  const season = value.trim();
  const match = /^(\d{4})(?:\/(\d{4}))?$/.exec(season);
  if (!match) return undefined;
  const startYear = Number(match[1]);
  const endYear = match[2] ? Number(match[2]) : undefined;
  if (startYear < 1900 || startYear > 2200) return undefined;
  if (endYear !== undefined && endYear !== startYear + 1) return undefined;
  return endYear === undefined ? String(startYear) : `${startYear}/${endYear}`;
}

export function seasonMatches(candidate: string, selectedSeason: string): boolean {
  const normalizedCandidate = normalizeSeasonLabel(candidate);
  const normalizedSelected = normalizeSeasonLabel(selectedSeason);
  if (!normalizedCandidate || !normalizedSelected) return false;
  if (normalizedCandidate === normalizedSelected) return true;

  const selectedYears = normalizedSelected.split('/');
  return selectedYears.length === 2 && selectedYears.includes(normalizedCandidate);
}

export function isCompletedFixture(status: unknown): boolean {
  return (
    typeof status === 'string' &&
    ['FINISHED', 'AFTER_ET', 'AFTER_PEN', 'FT', 'AET', 'PEN'].includes(status.toUpperCase())
  );
}

export function stableDocumentId(prefix: string, sourceId: string | number): string {
  return `${prefix}_${String(sourceId).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
