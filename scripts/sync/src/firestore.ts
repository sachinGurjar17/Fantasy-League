import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { isCompletedFixture, stableDocumentId, type ApiPlayerRecord } from './mapping.js';
import type { ImportPlan } from './api.js';
import { buildGameweeks } from '../../../src/lib/gameweeks.js';

const PLAYERS = 'players';
const FIXTURES = 'footballFixtures';
const PROVIDER = 'goal-api';

type Operation = {
  ref: FirebaseFirestore.DocumentReference;
  data: FirebaseFirestore.DocumentData;
};

export type ApplySummary = {
  scope: string;
  teams: number;
  players: number;
  fixtures: number;
  gameweeks: number;
  events: number;
  lineups: number;
  teamStatistics: number;
  manualScoringRequired: number;
  priceFieldsPreserved: number;
  failures: string[];
};

function goalPlayerDocId(goalApiId: string) {
  return stableDocumentId('gap', goalApiId);
}

function playerDocId(player: ApiPlayerRecord) {
  if (player.goalApiId) return goalPlayerDocId(player.goalApiId);
  if (player.officialIslId) return stableDocumentId('isl', player.officialIslId);
  throw new Error(`Player ${player.name} has no stable provider ID.`);
}

function identityKey(name: string | undefined, club: string | undefined) {
  const normalize = (value: string) =>
    value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  return name && club ? `${normalize(name)}|${normalize(club)}` : '';
}

function getString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function withoutUndefined<T extends Record<string, unknown>>(
  value: T,
): FirebaseFirestore.DocumentData {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined));
}

export function playerFields(
  player: ApiPlayerRecord,
  docId: string,
  existing: FirebaseFirestore.DocumentData | undefined,
) {
  const overrides = Array.isArray(existing?.manualOverrideFields)
    ? (existing.manualOverrideFields as unknown[]).filter(
        (field): field is string => typeof field === 'string',
      )
    : [];
  const next: FirebaseFirestore.DocumentData = {
    ...(player.goalApiId
      ? {
          goalApiId: player.goalApiId,
          goalApiExternalId: player.goalApiExternalId ?? null,
          goalApi: {
            id: player.goalApiId,
            externalId: player.goalApiExternalId ?? null,
            imageUrl: player.imageUrl ?? null,
            age: player.age ?? null,
            nationality: player.nationality ?? null,
            shirtNumber: player.shirtNumber ?? null,
            sourcePosition: player.sourcePosition ?? null,
            teamId: player.teamId ?? null,
            teamName: player.teamName ?? null,
            aggregateStatistics: player.aggregateStatistics,
            lastImportedAt: FieldValue.serverTimestamp(),
          },
        }
      : {}),
    ...(player.officialIslId
      ? {
          officialIslId: player.officialIslId,
          indianSuperLeague: {
            id: player.officialIslId,
            position: player.sourcePosition ?? null,
            shirtNumber: player.shirtNumber ?? null,
            lastImportedAt: FieldValue.serverTimestamp(),
          },
        }
      : {}),
    source: existing?.source === 'manual' ? 'manual' : (player.playerSource ?? PROVIDER),
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (!overrides.includes('name')) next.name = player.name;
  if (!overrides.includes('club')) next.club = player.teamName ?? '';
  if (!overrides.includes('position') && player.position) next.position = player.position;
  if (!overrides.includes('imageUrl') && player.imageUrl) next.imageUrl = player.imageUrl;
  if (!existing) {
    next.price = 0;
    next.priceSource = 'unset';
    next.fantasyPriceSet = false;
    next.active = false;
    next.needsReview = true;
    next.reviewReasons = [
      'fantasy_price',
      ...(player.position ? [] : ['position']),
      ...(player.teamName ? [] : ['club']),
    ];
    next.manualOverrideFields = [];
    next.playerDocumentId = docId;
  }
  return next;
}

async function commitOperations(db: Firestore, operations: Operation[], failures: string[]) {
  let committed = 0;
  for (let index = 0; index < operations.length; index += 450) {
    const batch = db.batch();
    const chunk = operations.slice(index, index + 450);
    chunk.forEach((operation) => batch.set(operation.ref, operation.data, { merge: true }));
    try {
      await batch.commit();
      committed += chunk.length;
    } catch (error) {
      failures.push(
        `Firestore batch ${Math.floor(index / 450) + 1}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return committed;
}

export async function savePreviewMetadata(
  db: Firestore,
  input: { hash: string; plan: ImportPlan; serializedSize: number },
) {
  const completedFixtures = input.plan.fixtures.filter((fixture) =>
    ['FINISHED', 'AFTER_ET', 'AFTER_PEN', 'FT', 'AET', 'PEN'].includes(
      (fixture.status ?? '').toUpperCase(),
    ),
  ).length;
  const preview = {
    planHash: input.hash,
    scope: input.plan.scope,
    leagueId: input.plan.league.id,
    leagueName: input.plan.league.name,
    country: input.plan.league.country ?? null,
    season: input.plan.season,
    coverage: input.plan.coverage,
    estimatedRequests: input.plan.estimatedRequests,
    requestsUsed: input.plan.requestCount,
    quotaRemaining: input.plan.quota.dailyRemaining ?? null,
    quotaLimit: input.plan.quota.dailyLimit ?? null,
    teams: input.plan.teams.length,
    players: input.plan.players.length,
    fixtures: input.plan.fixtures.length,
    gameweeks: buildGameweeks(input.plan.fixtures, input.plan.season).length,
    completedFixtures,
    detailFixtures: input.plan.details.length,
    eventsAvailable: input.plan.details.filter((detail) => detail.eventsAvailable).length,
    lineupsAvailable: input.plan.details.filter((detail) => detail.lineupsAvailable).length,
    teamStatisticsAvailable: input.plan.details.filter((detail) => detail.teamStatisticsAvailable)
      .length,
    playerMatchStatisticsAvailable: input.plan.details.some(
      (detail) => detail.playerMatchStatisticsAvailable,
    ),
    playerStatPayloadsObserved: input.plan.details.filter(
      (detail) => detail.playerMatchStatisticsAvailable,
    ).length,
    manualScoringRequired:
      input.plan.scope === 'details'
        ? input.plan.details.length
        : input.plan.fixtures.filter((fixture) => isCompletedFixture(fixture.status)).length,
    failures: input.plan.failures.slice(0, 25),
    createdAt: FieldValue.serverTimestamp(),
    planFileBytes: input.serializedSize,
  };
  await db
    .doc('integrations/goalApi')
    .set(
      { provider: PROVIDER, preview, lastPreviewAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
  return preview;
}

export async function applyImportPlan(db: Firestore, plan: ImportPlan): Promise<ApplySummary> {
  const summary: ApplySummary = {
    scope: plan.scope,
    teams: 0,
    players: 0,
    fixtures: 0,
    gameweeks: 0,
    events: 0,
    lineups: 0,
    teamStatistics: 0,
    manualScoringRequired: 0,
    priceFieldsPreserved: 0,
    failures: [],
  };
  const runRef = db.collection('syncRuns').doc();
  await runRef.set({
    provider: PROVIDER,
    scope: plan.scope,
    status: 'running',
    leagueId: plan.league.id,
    leagueName: plan.league.name,
    season: plan.season,
    requestCount: plan.requestCount,
    quotaRemaining: plan.quota.dailyRemaining ?? null,
    startedAt: FieldValue.serverTimestamp(),
  });

  const operations: Operation[] = [];
  if (plan.scope === 'catalog') {
    const gameweeks = buildGameweeks(plan.fixtures, plan.season);
    summary.gameweeks = gameweeks.length;
    const gameweekByFixtureId = new Map(
      gameweeks.flatMap((gameweek) =>
        gameweek.fixtures.map((fixture) => [fixture.goalApiId, gameweek] as const),
      ),
    );
    const existingMatchdays = await db.collection('matchdays').get();
    const existingMatchdaysById = new Map(
      existingMatchdays.docs.map((snapshot) => [snapshot.id, snapshot.data()]),
    );
    for (const gameweek of gameweeks) {
      const existing = existingMatchdaysById.get(gameweek.id);
      const firstKickoff = Timestamp.fromDate(new Date(gameweek.startAt));
      const fplDeadline = Timestamp.fromMillis(firstKickoff.toMillis() - 90 * 60 * 1000);
      const lastKickoff = Timestamp.fromDate(new Date(gameweek.endAt));
      operations.push({
        ref: db.doc(`matchdays/${gameweek.id}`),
        data: {
          number: gameweek.number,
          name: gameweek.name,
          season: gameweek.season,
          autoGenerated: true,
          source: 'fixture-sync',
          startAt: firstKickoff,
          endAt: lastKickoff,
          ...(existing?.deadlineSource === 'manual' && existing.deadline
            ? {}
            : { deadline: fplDeadline, deadlineSource: 'fixture-sync' }),
          ...(!existing ? { status: 'draft', createdAt: FieldValue.serverTimestamp() } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        },
      });
    }

    const existingPlayers = await db.collection(PLAYERS).get();
    const existingByGoalId = new Map<
      string,
      { id: string; data: FirebaseFirestore.DocumentData }
    >();
    const existingByOfficialId = new Map<
      string,
      { id: string; data: FirebaseFirestore.DocumentData }
    >();
    const existingByIdentity = new Map<
      string,
      { id: string; data: FirebaseFirestore.DocumentData }
    >();
    const claimedExistingDocIds = new Set<string>();
    for (const snapshot of existingPlayers.docs) {
      const data = snapshot.data();
      const sourceId = getString(data.goalApiId);
      if (sourceId) existingByGoalId.set(sourceId, { id: snapshot.id, data });
      const officialId = getString(data.officialIslId);
      if (officialId) existingByOfficialId.set(officialId, { id: snapshot.id, data });
      const key = identityKey(getString(data.name), getString(data.club));
      if (key) {
        const prior = existingByIdentity.get(key);
        const rank = (row: FirebaseFirestore.DocumentData | undefined) =>
          Number(row?.active === true) * 4 +
          Number(Array.isArray(row?.manualOverrideFields) && row.manualOverrideFields.length > 0) *
            2 +
          Number('price' in (row ?? {}));
        if (!prior || rank(data) > rank(prior.data))
          existingByIdentity.set(key, { id: snapshot.id, data });
      }
    }

    for (const team of plan.teams) {
      const id = stableDocumentId('gat', team.goalApiId);
      operations.push({
        ref: db.doc(`footballTeams/${id}`),
        data: {
          ...withoutUndefined(team),
          source: PROVIDER,
          updatedAt: FieldValue.serverTimestamp(),
        },
      });
    }
    summary.teams = plan.teams.length;

    for (const player of plan.players) {
      const identityMatches = [player.name, ...(player.identityAliases ?? [])]
        .map((name) => existingByIdentity.get(identityKey(name, player.teamName)))
        .filter((row): row is { id: string; data: FirebaseFirestore.DocumentData } => Boolean(row));
      const identityMatch = identityMatches.find((row) => !claimedExistingDocIds.has(row.id));
      const directMatch =
        (player.goalApiId ? existingByGoalId.get(player.goalApiId) : undefined) ??
        (player.officialIslId ? existingByOfficialId.get(player.officialIslId) : undefined);
      const existingEntry = directMatch ?? identityMatch;
      if (existingEntry) claimedExistingDocIds.add(existingEntry.id);
      const existing = existingEntry?.data;
      const id = existingEntry?.id ?? playerDocId(player);
      if (existing && ('price' in existing || 'active' in existing))
        summary.priceFieldsPreserved += 1;
      operations.push({
        ref: db.doc(`${PLAYERS}/${id}`),
        data: playerFields(player, id, existing),
      });
    }
    summary.players = plan.players.length;

    for (const fixture of plan.fixtures) {
      const id = stableDocumentId('gaf', fixture.goalApiId);
      const ref = db.doc(`${FIXTURES}/${id}`);
      const existingSnapshot = await ref.get();
      const existing = existingSnapshot.data();
      const gameweek = gameweekByFixtureId.get(fixture.goalApiId);
      const matchdayId = gameweek?.id ?? getString(existing?.fantasyMatchdayId);
      operations.push({
        ref,
        data: {
          ...withoutUndefined(fixture),
          goalApiId: fixture.goalApiId,
          goalApiExternalId: fixture.goalApiExternalId ?? null,
          goalLeagueId: plan.league.id,
          source: PROVIDER,
          statisticsReviewRequired: true,
          statisticsReviewReasons: [
            'GOAL API documents team-level match statistics; it has no per-player-per-match statistics resource. Enter fixture player stats through the Gameweeks & Scores CSV workflow or the manual fixture panel.',
          ],
          ...(matchdayId ? { fantasyMatchdayId: matchdayId } : {}),
          ...(gameweek ? { gameweekNumber: gameweek.number, gameweekName: gameweek.name } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        },
      });
      operations.push({
        ref: db.doc(`publicFixtures/${id}`),
        data: {
          ...withoutUndefined({
            goalApiId: fixture.goalApiId,
            date: fixture.date,
            status: fixture.status,
            round: fixture.round,
            fantasyMatchdayId: matchdayId,
            gameweekNumber: gameweek?.number,
            gameweekName: gameweek?.name,
            venue: fixture.venue,
            homeTeamName: fixture.homeTeamName,
            awayTeamName: fixture.awayTeamName,
            homeGoals: fixture.homeGoals,
            awayGoals: fixture.awayGoals,
            homeBadge: fixture.homeBadge,
            awayBadge: fixture.awayBadge,
            season: fixture.season,
          }),
          updatedAt: FieldValue.serverTimestamp(),
        },
      });
      if (isCompletedFixture(fixture.status)) summary.manualScoringRequired += 1;
    }
    summary.fixtures = plan.fixtures.length;
  } else {
    for (const detail of plan.details) {
      const fixtureRef = db.doc(`${FIXTURES}/${stableDocumentId('gaf', detail.fixtureId)}`);
      const details = {
        provider: PROVIDER,
        events: detail.events,
        lineups: detail.lineups,
        teamStatistics: detail.teamStatistics,
        eventsAvailable: detail.eventsAvailable,
        lineupsAvailable: detail.lineupsAvailable,
        teamStatisticsAvailable: detail.teamStatisticsAvailable,
        playerMatchStatisticsAvailable: detail.playerMatchStatisticsAvailable,
        scoreReviewRequired: true,
        scoreReviewReason: detail.playerMatchStatisticsAvailable
          ? 'GOAL API returned a player-stat payload, but its fields are not mapped or verified for fantasy scoring. Review it, then use Admin → Matchday Scoring for individual base points.'
          : 'No non-empty player-stat payload was observed in this fixture response. Use Admin → Matchday Scoring for individual player base points.',
        importComplete: detail.imported,
        attempted: true,
        importedAt: FieldValue.serverTimestamp(),
      };
      operations.push({
        ref: fixtureRef,
        data: {
          goalApiDetails: details,
          statisticsReviewRequired: true,
          statisticsReviewReasons: [details.scoreReviewReason],
          statsImportedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
      });
      summary.events += detail.events.length;
      if (detail.lineupsAvailable) summary.lineups += 1;
      if (detail.teamStatisticsAvailable) summary.teamStatistics += 1;
      summary.manualScoringRequired += 1;
    }
  }

  const committed = await commitOperations(db, operations, summary.failures);
  if (plan.scope === 'catalog') {
    const [activePlayersSnap, publicFixturesSnap] = await Promise.all([
      db.collection(PLAYERS).where('active', '==', true).get(),
      db.collection('publicFixtures').get(),
    ]);
    const playerItems = activePlayersSnap.docs.map((d) => {
      const v = d.data();
      const goalApi = v.goalApi && typeof v.goalApi === 'object' ? (v.goalApi as Record<string, unknown>) : {};
      const imageUrl = getString(v.imageUrl) || getString(goalApi.imageUrl);
      return withoutUndefined({
        id: d.id,
        name: getString(v.name),
        club: getString(v.club),
        position: getString(v.position),
        price: typeof v.price === 'number' ? v.price : Number(v.price ?? 0),
        active: true,
        imageUrl: imageUrl || undefined,
        goalApiId: getString(v.goalApiId) || getString(goalApi.id) || undefined,
        apiFootballId: getString(v.apiFootballId) || undefined,
      });
    });
    const fixtureItems = publicFixturesSnap.docs.map((d) => {
      const v = d.data();
      return withoutUndefined({
        id: d.id,
        date: getString(v.date) || undefined,
        status: getString(v.status) || undefined,
        round: getString(v.round) || undefined,
        season: getString(v.season) || undefined,
        fantasyMatchdayId: getString(v.fantasyMatchdayId) || undefined,
        gameweekNumber: typeof v.gameweekNumber === 'number' ? v.gameweekNumber : undefined,
        homeTeamName: getString(v.homeTeamName) || undefined,
        awayTeamName: getString(v.awayTeamName) || undefined,
        homeBadge: getString(v.homeBadge) || undefined,
        awayBadge: getString(v.awayBadge) || undefined,
        homeGoals: typeof v.homeGoals === 'number' ? v.homeGoals : undefined,
        awayGoals: typeof v.awayGoals === 'number' ? v.awayGoals : undefined,
      });
    });
    await Promise.all([
      db.doc('publicCatalog/players').set({
        items: playerItems,
        count: playerItems.length,
        updatedAt: FieldValue.serverTimestamp(),
      }),
      db.doc('publicCatalog/fixtures').set({
        items: fixtureItems,
        count: fixtureItems.length,
        updatedAt: FieldValue.serverTimestamp(),
      }),
    ]);
  }
  summary.failures.push(
    ...plan.failures.map((failure) => `${failure.operation}: ${failure.message}`),
  );
  const status = summary.failures.length ? 'completed_with_warnings' : 'completed';
  await runRef.set(
    {
      status,
      finishedAt: FieldValue.serverTimestamp(),
      counts: { ...summary, committedOperations: committed },
      failures: summary.failures.slice(0, 100),
    },
    { merge: true },
  );
  await db.doc('integrations/goalApi').set(
    {
      provider: PROVIDER,
      lastSyncAt: FieldValue.serverTimestamp(),
      lastRunId: runRef.id,
      lastRunStatus: status,
      lastFailure: summary.failures[0] ?? null,
      lastFailures: summary.failures.slice(0, 25),
      lastCounts: summary,
      leagueId: plan.league.id,
      leagueName: plan.league.name,
      season: plan.season,
      coverage: plan.coverage,
      requestsUsed: plan.requestCount,
      quotaRemaining: plan.quota.dailyRemaining ?? null,
      quotaLimit: plan.quota.dailyLimit ?? null,
    },
    { merge: true },
  );
  return summary;
}
