import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { config as loadDotenv } from 'dotenv';
import { GoalApiClient, discoverLeagues } from './api.js';
import { applyImportPlan, savePreviewMetadata } from './firestore.js';
import { makeCatalogPlan, makeDetailsPlan, type CachedFixture } from './plan.js';
import type { ImportPlan } from './api.js';
import { isCompletedFixture, normalizeSeasonLabel } from './mapping.js';
import { buildGameweeks } from '../../../src/lib/gameweeks.js';

const scriptDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(scriptDirectory, '.env');
const cacheDirectory = path.join(scriptDirectory, '.cache');
const planPath = path.join(cacheDirectory, 'goal-api-import-plan.json');
const quotaPath = path.join(cacheDirectory, 'goal-api-quota.json');
loadDotenv({ path: envPath, quiet: true });

function argsForCommand(command: string) {
  const parsed = parseArgs({
    args: process.argv.slice(3),
    options: {
      'league-id': { type: 'string' },
      season: { type: 'string' },
      scope: { type: 'string', default: 'catalog' },
      'max-requests': { type: 'string' },
      'fixture-limit': { type: 'string', default: '5' },
      'force-details': { type: 'boolean', default: false },
      'retry-failed': { type: 'boolean', default: false },
      confirm: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  if (parsed.positionals.length)
    throw new Error(
      `${command} does not accept positional arguments: ${parsed.positionals.join(' ')}`,
    );
  return parsed.values;
}

function requireApiKey() {
  const key = process.env.GOAL_API_KEY?.trim();
  if (!key) throw new Error(`GOAL_API_KEY is missing. Add it to ${envPath}.`);
  if (key.startsWith('VITE_'))
    throw new Error('Do not expose the GOAL API key as a VITE_ variable.');
  return key;
}

async function makeClient(maxRequests?: string) {
  const localDailyBudget = Number(process.env.API_REQUEST_BUDGET ?? 40);
  const configuredPerRun = Number(maxRequests ?? localDailyBudget);
  if (
    !Number.isInteger(localDailyBudget) ||
    localDailyBudget < 1 ||
    !Number.isInteger(configuredPerRun) ||
    configuredPerRun < 1
  )
    throw new Error('API request budgets must be positive integers.');

  const utcDay = new Date().toISOString().slice(0, 10);
  await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
  let usedToday = 0;
  if (existsSync(quotaPath)) {
    let saved: { utcDay?: unknown; used?: unknown };
    try {
      saved = JSON.parse(await readFile(quotaPath, 'utf8')) as { utcDay?: unknown; used?: unknown };
    } catch {
      throw new Error(
        `Local quota ledger ${quotaPath} is unreadable; do not reset it until you check your GOAL API dashboard.`,
      );
    }
    if (saved.utcDay === utcDay) {
      if (typeof saved.used !== 'number' || !Number.isInteger(saved.used) || saved.used < 0)
        throw new Error(
          `Local quota ledger ${quotaPath} is invalid; check the GOAL API dashboard before resetting it.`,
        );
      usedToday = saved.used;
    }
  }
  const dailyRemainingLocal = Math.max(0, localDailyBudget - usedToday);
  const beforeRequest = async () => {
    if (usedToday >= localDailyBudget)
      throw new Error(
        `Local UTC-day safety budget reached (${localDailyBudget}). No API request was sent.`,
      );
    usedToday += 1;
    await writeFile(quotaPath, JSON.stringify({ utcDay, used: usedToday }, null, 2), {
      mode: 0o600,
    });
  };
  const client = new GoalApiClient({
    apiKey: requireApiKey(),
    maxRequests: Math.min(configuredPerRun, dailyRemainingLocal),
    beforeRequest,
  });
  return client;
}

function getAdminFirestore() {
  const credentialPath = path.resolve(
    scriptDirectory,
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH ?? 'credentials/serviceAccountKey.json',
  );
  if (!existsSync(credentialPath))
    throw new Error(
      `Firebase service account JSON not found at ${credentialPath}. Keep it in the local sync folder and out of Git.`,
    );
  const credential = JSON.parse(readFileSync(credentialPath, 'utf8')) as { project_id?: string };
  const app =
    getApps()[0] ??
    initializeApp({ credential: cert(credentialPath), projectId: credential.project_id });
  return getFirestore(app);
}

function planHash(plan: ImportPlan) {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}

function exactIsl(row: { name: string; country?: string }) {
  return (
    row.name.trim().toLowerCase() === 'indian super league' &&
    row.country?.trim().toLowerCase() === 'india'
  );
}

async function discover() {
  const client = await makeClient();
  const candidates = await discoverLeagues(client);
  const exact = candidates.filter(exactIsl);
  if (!exact.length) {
    console.log('No exact Indian Super League / India entry was returned by GOAL API discovery.');
    console.log('Returned search candidates:');
    candidates.forEach((row) =>
      console.log(
        `  ${row.name} · ${row.country ?? 'country unavailable'} · ID ${row.id} · season ${row.season ?? 'not reported'}`,
      ),
    );
    return;
  }
  console.log('Exact Indian Super League entries returned by GOAL API:');
  exact.forEach((row) =>
    console.log(
      `  ${row.name} · ${row.country} · ID ${row.id} · season ${row.season ?? 'not reported'}`,
    ),
  );
  console.log(
    'The preview step verifies the selected league record and checks the live endpoints before importing.',
  );
  printQuota(client);
}

async function readCachedFixtures(leagueId: string, season: string): Promise<CachedFixture[]> {
  const snapshot = await getAdminFirestore().collection('footballFixtures').get();
  return snapshot.docs.flatMap((doc) => {
    const row = doc.data();
    const goalApiId = typeof row.goalApiId === 'string' ? row.goalApiId : undefined;
    if (row.goalLeagueId !== leagueId || String(row.season) !== season || !goalApiId) return [];
    const status = typeof row.status === 'string' ? row.status : undefined;
    if (!isCompletedFixture(status)) return [];
    return [
      {
        goalApiId,
        goalApiExternalId:
          typeof row.goalApiExternalId === 'string' ? row.goalApiExternalId : undefined,
        documentId: doc.id,
        date: typeof row.date === 'string' ? row.date : undefined,
        status,
        statusLong: status,
        leagueId,
        season,
        round: typeof row.round === 'string' ? row.round : undefined,
        venue: typeof row.venue === 'string' ? row.venue : undefined,
        homeTeamId: typeof row.homeTeamId === 'string' ? row.homeTeamId : undefined,
        homeTeamName: typeof row.homeTeamName === 'string' ? row.homeTeamName : undefined,
        awayTeamId: typeof row.awayTeamId === 'string' ? row.awayTeamId : undefined,
        awayTeamName: typeof row.awayTeamName === 'string' ? row.awayTeamName : undefined,
        homeGoals: typeof row.homeGoals === 'number' ? row.homeGoals : undefined,
        awayGoals: typeof row.awayGoals === 'number' ? row.awayGoals : undefined,
        detailsImported: row.goalApiDetails?.importComplete === true,
        detailsAttempted:
          row.goalApiDetails?.attempted === true || row.goalApiDetails?.importComplete === true,
      },
    ];
  });
}

async function preview(args: ReturnType<typeof argsForCommand>) {
  const leagueId = args['league-id'];
  const season = args.season?.trim();
  if (!leagueId || !season || !normalizeSeasonLabel(season))
    throw new Error(
      'Usage: npm --prefix scripts/sync run preview -- --league-id <ID> --season <SEASON_FROM_DISCOVERY> [--scope catalog|details]',
    );
  const scope = args.scope;
  if (scope !== 'catalog' && scope !== 'details')
    throw new Error('--scope must be catalog or details.');

  const firestore = getAdminFirestore();
  const client = await makeClient(args['max-requests']);
  let plan: ImportPlan;
  if (scope === 'catalog') {
    plan = await makeCatalogPlan(client, leagueId, season);
  } else {
    const cached = await readCachedFixtures(leagueId, season);
    const metadata = await firestore.doc('integrations/goalApi').get();
    const saved = metadata.data() ?? {};
    if (saved.leagueId !== leagueId || String(saved.season) !== season || !saved.leagueName)
      throw new Error(
        'No catalog import is recorded for this league and season. Run and apply a catalog preview first.',
      );
    plan = await makeDetailsPlan(
      client,
      { id: leagueId, name: String(saved.leagueName), country: 'India', season },
      season,
      cached,
      Number(args['fixture-limit']),
      args['force-details'],
      args['retry-failed'],
    );
  }
  plan.quota = { ...client.quota };
  plan.requestCount = client.requestCount;
  const serialized = JSON.stringify(plan, null, 2);
  await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
  await writeFile(planPath, serialized, { mode: 0o600 });
  const hash = planHash(plan);
  await savePreviewMetadata(firestore, {
    hash,
    plan,
    serializedSize: Buffer.byteLength(serialized),
  });

  console.log(`\nGOAL API ${scope} preview (read-only API preview; no imported records written):`);
  console.log(
    `  League: ${plan.league.name} · ${plan.league.country ?? 'country unavailable'} · ${plan.league.id}`,
  );
  console.log(`  Season: ${plan.season}`);
  if (scope === 'catalog') {
    console.log(`  Clubs: ${plan.teams.length}`);
    console.log(`  Current official ISL squad players: ${plan.players.length}`);
    console.log(`  Fixtures/results: ${plan.fixtures.length}`);
    console.log(`  Auto-generated gameweeks: ${buildGameweeks(plan.fixtures, plan.season).length}`);
    console.log(
      `  Completed fixtures: ${plan.fixtures.filter((row) => isCompletedFixture(row.status)).length}`,
    );
    console.log(
      '  Official ISL club squads define the current roster; matched GOAL API profiles add player IDs and images.',
    );
  } else {
    console.log(`  Completed fixtures selected: ${plan.details.length}`);
    console.log(
      `  Event responses returned: ${plan.details.filter((row) => row.eventsAvailable).length}`,
    );
    console.log(`  Lineups present: ${plan.details.filter((row) => row.lineupsAvailable).length}`);
    console.log(
      `  Team match statistics present: ${plan.details.filter((row) => row.teamStatisticsAvailable).length}`,
    );
    console.log(
      `  Fixture responses with a non-empty player-stat payload: ${plan.details.filter((row) => row.playerMatchStatisticsAvailable).length}`,
    );
    console.log(
      '  Player-stat payloads remain review-only until their fields are verified and mapped; use manual scoring for fantasy points.',
    );
  }
  console.log(`  Estimated requests: ${plan.estimatedRequests}`);
  console.log(`  Requests used while previewing: ${plan.requestCount}`);
  printQuota(client);
  if (plan.failures.length) {
    console.log(`  Preview warnings: ${plan.failures.length}`);
    plan.failures.forEach((failure) =>
      console.log(`    - ${failure.operation}: ${failure.message}`),
    );
  }
  console.log(`\nLocal plan: ${planPath}`);
  console.log(`Plan hash: ${hash}`);
  console.log('Review the plan before applying it.');
}

function printQuota(client: GoalApiClient) {
  console.log(`API requests used this run: ${client.requestCount}`);
  console.log(
    `Requests remaining from API response: ${client.quota.dailyRemaining ?? 'not reported'}`,
  );
  if (client.quota.dailyLimit !== undefined)
    console.log(`Daily limit from API response: ${client.quota.dailyLimit}`);
  if (client.quota.resetAt !== undefined)
    console.log(`Quota reset (Unix time): ${client.quota.resetAt}`);
}

async function apply(confirm?: string, dryRun?: boolean) {
  if (!existsSync(planPath))
    throw new Error(`No local preview plan exists at ${planPath}. Run preview first.`);
  const plan = JSON.parse(await readFile(planPath, 'utf8')) as ImportPlan;
  const hash = planHash(plan);
  if (
    plan.formatVersion !== 2 ||
    plan.provider !== 'goal-api' ||
    plan.league.name.trim().toLowerCase() !== 'indian super league' ||
    plan.league.country?.trim().toLowerCase() !== 'india'
  )
    throw new Error(
      'The saved plan is not a verified GOAL API Indian Super League plan. Run discovery and preview again.',
    );
  const createdAt = Date.parse(plan.createdAt);
  if (!Number.isFinite(createdAt) || Date.now() - createdAt > 24 * 60 * 60 * 1000)
    throw new Error('This preview is older than 24 hours. Run preview again before applying.');

  const firestore = getAdminFirestore();
  const metadata = await firestore.doc('integrations/goalApi').get();
  const lastPreview = metadata.data()?.preview as { planHash?: string } | undefined;
  if (lastPreview?.planHash !== hash)
    throw new Error(
      'The admin dashboard preview does not match this plan. Re-run preview before applying.',
    );

  console.log('Plan to be written:');
  console.log(`  ${plan.league.name}, season ${plan.season}, scope ${plan.scope}`);
  console.log(
    `  ${plan.teams.length} clubs, ${plan.players.length} players, ${plan.fixtures.length} fixtures, ${buildGameweeks(plan.fixtures, plan.season).length} auto-generated gameweeks, ${plan.details.length} detail records`,
  );
  console.log(
    '  Fantasy prices, active flags, manual player overrides and fixture-to-matchday mappings are preserved.',
  );
  console.log(
    '  GOAL API does not provide documented per-player match stats; no fantasy player scores are generated.',
  );
  if (dryRun) {
    console.log('\n--dry-run supplied: Firestore imported records were not written.');
    return;
  }

  const confirmationToken = `${plan.league.id}-${plan.season}-${plan.scope}`;
  const exactConfirmation = `APPLY ${confirmationToken}`;
  if (confirm !== confirmationToken) {
    if (!process.stdin.isTTY)
      throw new Error(`For non-interactive use pass --confirm ${confirmationToken}.`);
    const { createInterface } = await import('node:readline/promises');
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const response = await terminal.question(
        `Type "${exactConfirmation}" to write these records: `,
      );
      if (response.trim() !== exactConfirmation) {
        console.log('Confirmation did not match. No import records were written.');
        return;
      }
    } finally {
      terminal.close();
    }
  }

  let summary: Awaited<ReturnType<typeof applyImportPlan>>;
  try {
    summary = await applyImportPlan(firestore, plan);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      const failedRun = await firestore.collection('syncRuns').add({
        provider: 'goal-api',
        status: 'failed',
        leagueId: plan.league.id,
        leagueName: plan.league.name,
        season: plan.season,
        scope: plan.scope,
        failure: message,
        finishedAt: FieldValue.serverTimestamp(),
      });
      await firestore.doc('integrations/goalApi').set(
        {
          lastAttemptAt: FieldValue.serverTimestamp(),
          lastRunId: failedRun.id,
          lastRunStatus: 'failed',
          lastFailure: message,
          lastFailures: [message],
        },
        { merge: true },
      );
    } catch (recordError) {
      console.error(
        `Could not record Firestore failure status: ${recordError instanceof Error ? recordError.message : String(recordError)}`,
      );
    }
    throw error;
  }
  console.log('\nSync complete:');
  Object.entries(summary).forEach(([key, value]) => {
    if (key !== 'failures') console.log(`  ${key}: ${value}`);
  });
  if (summary.failures.length) {
    console.log('Warnings and failures:');
    summary.failures.forEach((failure) => console.log(`  - ${failure}`));
  }
}

async function main() {
  const command = process.argv[2];
  if (!command || !['discover', 'preview', 'apply'].includes(command))
    throw new Error('Choose one command: discover, preview, or apply.');
  const args = argsForCommand(command);
  if (command === 'discover') return discover();
  if (command === 'preview') return preview(args);
  return apply(args.confirm, args['dry-run']);
}

main().catch((error: unknown) => {
  console.error(
    `GOAL API sync stopped safely: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
