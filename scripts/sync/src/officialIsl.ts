import { mapPosition, type ApiPlayerRecord, type ApiTeamRecord } from './mapping.js';

export type OfficialIslClub = {
  name: string;
  slug: string;
  goalApiTeamName: string;
};

export const officialIslClubs: OfficialIslClub[] = [
  { name: 'Bengaluru FC', slug: '656-bengaluru-fc-profile', goalApiTeamName: 'Bengaluru' },
  { name: 'Chennaiyin FC', slug: '505-chennaiyin-fc-profile', goalApiTeamName: 'Chennaiyin' },
  {
    name: 'Churchill Brothers SC',
    slug: '1101-churchill-brothers-sc-profile',
    goalApiTeamName: 'Churchill Brothers',
  },
  {
    name: 'East Bengal FC',
    slug: '1102-east-bengal-fc-profile',
    goalApiTeamName: 'East Bengal II',
  },
  { name: 'FC Goa', slug: '496-fc-goa-profile', goalApiTeamName: 'Goa' },
  { name: 'Inter Kashi', slug: '2354-inter-kashi-fc-profile', goalApiTeamName: 'Inter Kashi' },
  {
    name: 'Kerala Blasters FC',
    slug: '498-kerala-blasters-fc-profile',
    goalApiTeamName: 'Kerala Blasters',
  },
  {
    name: 'Mohun Bagan Super Giant',
    slug: '1874-mohun-bagan-super-giant-profile',
    goalApiTeamName: 'Mohun Bagan',
  },
  { name: 'Mumbai City FC', slug: '506-mumbai-city-fc-profile', goalApiTeamName: 'Mumbai City' },
  {
    name: 'NorthEast United FC',
    slug: '504-northeast-united-fc-profile',
    goalApiTeamName: 'NorthEast United',
  },
  { name: 'Odisha FC', slug: '1499-odisha-fc-profile', goalApiTeamName: 'Odisha' },
  { name: 'Punjab FC', slug: '1252-punjab-fc-profile', goalApiTeamName: 'Punjab' },
  {
    name: 'Sporting Club Delhi',
    slug: '3234-sporting-club-delhi-profile',
    goalApiTeamName: 'SC Delhi',
  },
];

type OfficialPlayer = {
  player_id: string | number;
  full_name: string;
  short_name?: string;
  player_short_name?: string;
  position_name?: string;
  jersey_number?: string | number;
  country_name?: string;
};

export type OfficialSquad = {
  club: OfficialIslClub;
  players: ApiPlayerRecord[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function normalizeName(value: string) {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeClubName(value: string) {
  return normalizeName(value)
    .replace(/\b(fc|sc)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseEmbeddedObject(source: string, start: number) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) return JSON.parse(source.slice(start, index + 1));
    }
  }
  throw new Error('Official squad object was incomplete.');
}

function readSquadPayload(html: string, club: OfficialIslClub): OfficialPlayer[] {
  const marker = 'window.squadDetailsWidgetData = ';
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) throw new Error(`${club.name}: official squad payload was not found.`);
  const jsonStart = markerIndex + marker.length;

  let payload: unknown;
  try {
    const objectStart = html.indexOf('{', jsonStart);
    if (objectStart < 0) throw new Error('Squad object was not found.');
    payload = parseEmbeddedObject(html, objectStart);
  } catch {
    throw new Error(`${club.name}: official squad payload was not valid JSON.`);
  }
  if (!isRecord(payload))
    throw new Error(`${club.name}: official squad payload was not an object.`);

  const pageClub = isRecord(payload.sourceObjectDetails)
    ? payload.sourceObjectDetails.source_object_entity_display_name
    : undefined;
  if (typeof pageClub === 'string' && normalizeClubName(pageClub) !== normalizeClubName(club.name))
    throw new Error(`${club.name}: official page returned the ${pageClub} squad.`);

  const squads = isRecord(payload.squads) ? payload.squads : {};
  const rawData = isRecord(payload.rawData) ? payload.rawData : {};
  const rows = Array.isArray(squads.players)
    ? squads.players
    : Array.isArray(rawData.players)
      ? rawData.players
      : [];
  const players = rows.filter(
    (row): row is OfficialPlayer =>
      isRecord(row) &&
      (typeof row.player_id === 'number' || typeof row.player_id === 'string') &&
      typeof row.full_name === 'string' &&
      Boolean(row.full_name.trim()),
  );
  if (!players.length) throw new Error(`${club.name}: official squad returned no players.`);
  return players;
}

async function fetchOfficialClub(club: OfficialIslClub): Promise<OfficialPlayer[]> {
  const response = await fetch(`https://www.indiansuperleague.com/clubs/${club.slug}/squad`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ISLFantasyLeague/1.0)' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new Error(`${club.name}: official squad request returned HTTP ${response.status}.`);
  return readSquadPayload(await response.text(), club);
}

function playerNameKeys(player: OfficialPlayer) {
  return [player.full_name, player.short_name, player.player_short_name]
    .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    .map(normalizeName);
}

function matchGoalPlayer(
  official: OfficialPlayer,
  goalPlayers: ApiPlayerRecord[],
  usedGoalIds: Set<string>,
): ApiPlayerRecord | undefined {
  const officialKeys = playerNameKeys(official);
  const officialTokens = new Set(normalizeName(official.full_name).split(' '));
  const candidates = goalPlayers.flatMap((candidate) => {
    if (!candidate.goalApiId || usedGoalIds.has(candidate.goalApiId)) return [];
    const goalName = normalizeName(candidate.name);
    if (officialKeys.includes(goalName)) return [{ candidate, score: 3 }];
    const goalTokens = new Set(goalName.split(' '));
    if (goalTokens.size > 1 && goalTokens.size === officialTokens.size) {
      if ([...goalTokens].every((token) => officialTokens.has(token)))
        return [{ candidate, score: 2 }];
    }
    if (goalTokens.size > 1 && [...goalTokens].every((token) => officialTokens.has(token)))
      return [{ candidate, score: 1 }];
    return [];
  });
  candidates.sort(
    (first, second) =>
      second.score - first.score ||
      Number(Boolean(second.candidate.position)) - Number(Boolean(first.candidate.position)) ||
      Number(Boolean(second.candidate.imageUrl)) - Number(Boolean(first.candidate.imageUrl)),
  );
  const best = candidates[0];
  if (!best) return undefined;
  usedGoalIds.add(best.candidate.goalApiId as string);
  return best.candidate;
}

function numeric(value: string | number | undefined): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value)))
    return Number(value);
  return undefined;
}

export async function makeOfficialIslSquads(
  teams: ApiTeamRecord[],
  playerRowsByTeam: Map<string, ApiPlayerRecord[]>,
): Promise<OfficialSquad[]> {
  const teamByName = new Map(teams.map((team) => [normalizeName(team.name), team]));
  const results = await Promise.all(
    officialIslClubs.map(async (club) => {
      const team = teamByName.get(normalizeName(club.goalApiTeamName));
      if (!team)
        throw new Error(
          `${club.name}: GOAL API did not return the participating ${club.goalApiTeamName} club.`,
        );
      const goalPlayers = playerRowsByTeam.get(team.goalApiId) ?? [];
      const usedGoalIds = new Set<string>();
      const officialPlayers = await fetchOfficialClub(club);
      const seenOfficialIds = new Set<string>();
      const players = officialPlayers.flatMap((official) => {
        const officialIslId = String(official.player_id);
        if (seenOfficialIds.has(officialIslId)) return [];
        seenOfficialIds.add(officialIslId);
        const goalPlayer = matchGoalPlayer(official, goalPlayers, usedGoalIds);
        return [
          {
            ...(goalPlayer ?? {}),
            goalApiId: goalPlayer?.goalApiId,
            goalApiExternalId: goalPlayer?.goalApiExternalId,
            officialIslId,
            identityAliases: [
              official.full_name,
              official.short_name,
              official.player_short_name,
              goalPlayer?.name,
            ].filter(
              (value): value is string => typeof value === 'string' && Boolean(value.trim()),
            ),
            playerSource: goalPlayer ? 'goal-api' : 'indian-super-league',
            name: official.full_name.trim(),
            imageUrl: goalPlayer?.imageUrl,
            nationality: official.country_name ?? goalPlayer?.nationality,
            shirtNumber: numeric(official.jersey_number),
            position: mapPosition(official.position_name),
            sourcePosition: official.position_name,
            teamId: team.goalApiId,
            teamName: team.name,
            aggregateStatistics: goalPlayer?.aggregateStatistics ?? {},
          } satisfies ApiPlayerRecord,
        ];
      });
      return { club, players };
    }),
  );
  return results;
}
