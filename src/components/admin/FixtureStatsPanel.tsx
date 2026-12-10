import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, FileUp } from 'lucide-react';
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../../firebase';
import {
  DEFAULT_FOOTBALL_SCORING,
  type FootballScoring,
  type Player,
  type PlayerMatchStats,
  type Position,
  type RedCardType,
} from '../../types';
import { normalizeFootballScoring } from '../../lib/seasonConfig';
import {
  calculateGameweekPlayerScores,
  calculatePlayerMatchPoints,
  type GameweekPlayerScore,
} from '../../lib/footballScoring';
import { buildGameweeks } from '../../lib/gameweeks';
import { createCsv, parseCsv, PLAYER_STATS_CSV_COLUMNS } from '../../lib/playerStatsCsv';

type Fixture = {
  id: string;
  fantasyMatchdayId?: string;
  gameweekNumber?: number;
  round?: string;
  season?: string;
  date?: string;
  status?: string;
  homeTeamName?: string;
  awayTeamName?: string;
  homeGoals?: number;
  awayGoals?: number;
};

type CsvPreviewRow = {
  rowNumber: number;
  playerId: string;
  fixtureId: string;
  playerName: string;
  teamName: string;
  fixtureLabel: string;
  statsSummary: string;
  stats?: PlayerMatchStats;
  breakdown?: ReturnType<typeof calculatePlayerMatchPoints>;
  missing: string[];
  errors: string[];
  existing: boolean;
};

const csvNumberFields = {
  minutes: 'minutes',
  goals: 'goals',
  assists: 'assists',
  goals_conceded: 'goalsConceded',
  saves: 'saves',
  penalties_saved: 'penaltiesSaved',
  penalties_missed: 'penaltiesMissed',
  yellow_cards: 'yellowCards',
  own_goals: 'ownGoals',
  clearances: 'clearances',
  blocks: 'blocks',
  interceptions: 'interceptions',
  tackles: 'tackles',
  ball_recoveries: 'ballRecoveries',
  bonus_points: 'bonusPoints',
} as const;

const csvRedCardTypes: RedCardType[] = ['none', 'straight', 'second-yellow'];
const csvPositions: Position[] = ['GK', 'DEF', 'MID', 'FWD'];

function csvDate(value?: unknown) {
  if (typeof value === 'string') return value;
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return '';
}

const numberFields = [
  'minutes',
  'goals',
  'assists',
  'goalsConceded',
  'saves',
  'penaltiesSaved',
  'penaltiesMissed',
  'yellowCards',
  'ownGoals',
  'clearances',
  'blocks',
  'interceptions',
  'tackles',
  'ballRecoveries',
  'bonusPoints',
] as const;

function normalizeClub(value?: string) {
  return (value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/north east/g, 'northeast')
    .replace(/\b(fc|sc|sg|ac|afc|super giant|sporting|club)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function makeBlankStats(player: Player, fixtureId: string, matchdayId: string): PlayerMatchStats {
  return {
    playerId: player.id,
    fixtureId,
    matchdayId,
    positionAtMatch: player.position,
    minutes: 0,
    goals: 0,
    assists: 0,
    goalsConceded: 0,
    saves: 0,
    penaltiesSaved: 0,
    penaltiesMissed: 0,
    yellowCards: 0,
    redCardType: 'none',
    ownGoals: 0,
    clearances: 0,
    blocks: 0,
    interceptions: 0,
    tackles: 0,
    ballRecoveries: 0,
    bonusPoints: 0,
    source: 'manual',
    manualOverride: true,
  };
}

function parseStats(
  value: Record<string, unknown>,
  player: Player,
  fixtureId: string,
  matchdayId: string,
) {
  const blank = makeBlankStats(player, fixtureId, matchdayId);
  const parsed = { ...blank };
  for (const key of numberFields) {
    const number = value[key];
    if (typeof number === 'number' && Number.isFinite(number)) parsed[key] = number;
  }
  const redCardType = value.redCardType;
  if (redCardType === 'straight' || redCardType === 'second-yellow' || redCardType === 'none')
    parsed.redCardType = redCardType;
  const position = value.positionAtMatch;
  if (position === 'GK' || position === 'DEF' || position === 'MID' || position === 'FWD')
    parsed.positionAtMatch = position;
  return parsed;
}

const CHATGPT_PROMPT_TEMPLATE = `Fill this TOUCHLINE ISL Fantasy player-stats CSV using official match data.
Rules:
1. Keep header row and all ID/identity columns unchanged: player_id, fixture_id, player_name, team_name, player_position, match_date, home_team, away_team.
2. Fill EVERY stat cell with a whole number >= 0 (enter 0 if the event did not happen or player did not play):
   minutes (0-130), goals, assists, goals_conceded (while on pitch), saves, penalties_saved, penalties_missed, yellow_cards, own_goals, clearances, blocks, interceptions, tackles, ball_recoveries, bonus_points (0, 1, 2, or 3).
3. For red_card_type, enter strictly one of: none, straight, second-yellow. (For a second yellow dismissal, put 1 in yellow_cards and second-yellow in red_card_type.)
4. Return the completed table as a downloadable CSV file with exact column order preserved.`;

export type GameweekMatchProgress = {
  importedMatches: number;
  totalMatches: number;
};

/** Unified gameweek & per-match CSV export/import panel for calculating fantasy scores. */
export function FixtureStatsPanel({
  matchdayId,
  matchdayNumber,
  matchdayName,
  matchdaySeason,
  matchdayStartAtIso,
  published,
  playersList,
  onMatchProgress,
  onCalculated,
}: {
  matchdayId: string;
  matchdayNumber?: number;
  matchdayName?: string;
  matchdaySeason?: string;
  matchdayStartAtIso?: string;
  published: boolean;
  playersList: Player[];
  onMatchProgress?: (progress: GameweekMatchProgress) => void;
  onCalculated: (
    scores: Record<string, GameweekPlayerScore>,
    meta: GameweekMatchProgress,
  ) => Promise<void>;
}) {
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [exportScope, setExportScope] = useState<string>('ALL');
  const [importedFixtureCounts, setImportedFixtureCounts] = useState<Record<string, number>>({});
  const [scoring, setScoring] = useState<FootballScoring>(DEFAULT_FOOTBALL_SCORING);
  const [loading, setLoading] = useState(false);
  const [previewRows, setPreviewRows] = useState<CsvPreviewRow[]>([]);
  const [csvFileName, setCsvFileName] = useState('');
  const [importing, setImporting] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [notice, setLocalNotice] = useState('');
  const csvInput = useRef<HTMLInputElement>(null);

  const bonusPointOptions = useMemo(
    () =>
      [...new Set([0, ...Object.values(scoring.bonusPointsByRank)])].sort(
        (left, right) => right - left,
      ),
    [scoring.bonusPointsByRank],
  );

  async function refreshImportedCounts(firestore: NonNullable<typeof db>, rows: Fixture[]) {
    const counts: Record<string, number> = {};
    await Promise.all(
      rows.map(async (fixture) => {
        const snap = await getDocs(collection(firestore, 'footballFixtures', fixture.id, 'playerStats'));
        counts[fixture.id] = snap.size;
      }),
    );
    setImportedFixtureCounts(counts);
    const eligible = rows.filter((fixture) => fixture.status?.toUpperCase() !== 'CANCELLED');
    const importedMatches = eligible.filter((fixture) => (counts[fixture.id] ?? 0) > 0).length;
    onMatchProgress?.({ importedMatches, totalMatches: eligible.length });
  }

  useEffect(() => {
    setPreviewRows([]);
    setCsvFileName('');
    setLocalNotice('');
    setExportScope('ALL');
    if (!db || !matchdayId) {
      setFixtures([]);
      setImportedFixtureCounts({});
      return;
    }
    const firestore = db;
    let active = true;
    setLoading(true);
    Promise.all([
      getDocs(
        query(collection(firestore, 'footballFixtures'), where('fantasyMatchdayId', '==', matchdayId)),
      ),
      getDoc(doc(firestore, 'config', 'footballScoring')),
    ])
      .then(async ([fixtureSnapshot, scoringSnapshot]) => {
        if (!active) return;
        let rows = fixtureSnapshot.docs
          .map((snapshot) => ({ id: snapshot.id, ...snapshot.data() }) as Fixture)
          .sort((left, right) => (left.date ?? '').localeCompare(right.date ?? ''));

        // Fallback if fixtures use gameweekNumber or inferred calendar-week grouping
        // (for instance when a manual matchday ID differs from fixture.fantasyMatchdayId).
        if (!rows.length) {
          const allFixturesSnap = await getDocs(collection(firestore, 'footballFixtures'));
          if (!active) return;
          const allFixtures = allFixturesSnap.docs.map(
            (snapshot) => ({ id: snapshot.id, ...snapshot.data() }) as Fixture,
          );
          const targetSeason =
            matchdaySeason ||
            [...new Set(allFixtures.map((f) => f.season).filter(Boolean))].sort(
              (a, b) => Number(b!.slice(0, 4)) - Number(a!.slice(0, 4)) || b!.localeCompare(a!),
            )[0];
          const scopedFixtures = targetSeason
            ? allFixtures.filter((f) => !f.season || f.season === targetSeason)
            : allFixtures;
          const byIdOrNumber = scopedFixtures.filter(
            (f) =>
              f.fantasyMatchdayId === matchdayId ||
              (matchdayNumber !== undefined &&
                matchdayNumber > 0 &&
                f.gameweekNumber === matchdayNumber),
          );
          if (byIdOrNumber.length) {
            rows = byIdOrNumber;
          } else {
            const validDated = scopedFixtures.filter(
              (f) => f.date && Number.isFinite(Date.parse(f.date)),
            );
            const weeks = buildGameweeks(validDated, targetSeason ?? '');
            const matchedWeek = weeks.find(
              (w) => w.id === matchdayId || (matchdayNumber !== undefined && w.number === matchdayNumber),
            );
            if (matchedWeek) {
              rows = matchedWeek.fixtures;
            } else if (matchdayStartAtIso && Number.isFinite(Date.parse(matchdayStartAtIso))) {
              const startMs = Date.parse(matchdayStartAtIso) - 12 * 60 * 60 * 1000;
              const endMs = Date.parse(matchdayStartAtIso) + 6 * 24 * 60 * 60 * 1000;
              rows = validDated.filter((f) => {
                const t = Date.parse(f.date!);
                return t >= startMs && t <= endMs;
              });
            }
          }
          rows = [...rows].sort((left, right) => (left.date ?? '').localeCompare(right.date ?? ''));
        }

        setFixtures(rows);
        setScoring(
          normalizeFootballScoring(scoringSnapshot.exists() ? scoringSnapshot.data() : {}),
        );
        await refreshImportedCounts(firestore, rows);
      })
      .catch((error) => {
        console.error('Could not load fixtures for CSV scoring', error);
        if (active)
          setLocalNotice('Could not load the fixtures or scoring settings for this gameweek.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [matchdayId, matchdayNumber, matchdaySeason, matchdayStartAtIso]);

  function downloadCsvTemplate() {
    const nonCancelled = fixtures.filter((fixture) => fixture.status?.toUpperCase() !== 'CANCELLED');
    const targetFixtures =
      exportScope === 'ALL'
        ? nonCancelled
        : exportScope === 'PENDING'
          ? nonCancelled.filter((fixture) => (importedFixtureCounts[fixture.id] ?? 0) === 0)
          : nonCancelled.filter((fixture) => fixture.id === exportScope);

    const rows = targetFixtures.flatMap((fixture) => {
      const home = normalizeClub(fixture.homeTeamName);
      const away = normalizeClub(fixture.awayTeamName);
      const matchingPlayers = playersList
        .filter((player) => {
          const club = normalizeClub(player.club);
          return player.active && (club === home || club === away);
        })
        .sort(
          (left, right) =>
            left.club.localeCompare(right.club) || left.name.localeCompare(right.name),
        );

      return matchingPlayers.map((player) => {
        const values: Record<string, string> = {
          player_id: player.id,
          fixture_id: fixture.id,
          player_name: player.name,
          team_name: player.club,
          player_position: player.position,
          match_date: csvDate(fixture.date),
          home_team: fixture.homeTeamName ?? '',
          away_team: fixture.awayTeamName ?? '',
        };
        return PLAYER_STATS_CSV_COLUMNS.map((column) => values[column] ?? '');
      });
    });

    if (!rows.length) {
      const teamNames = targetFixtures
        .flatMap((f) => [f.homeTeamName, f.awayTeamName])
        .filter(Boolean)
        .join(', ');
      setLocalNotice(
        teamNames
          ? `No active roster players matched the clubs in ${matchdayName ?? matchdayId} (${teamNames}). Check player club names in Admin → Players.`
          : 'No active roster players matched the selected export scope.',
      );
      return;
    }

    const scopeSlug =
      exportScope === 'ALL'
        ? 'all-matches'
        : exportScope === 'PENDING'
          ? 'pending-matches'
          : targetFixtures[0]
          ? `${normalizeClub(targetFixtures[0].homeTeamName)}-vs-${normalizeClub(targetFixtures[0].awayTeamName)}`.replace(
              /\s+/g,
              '-',
            )
          : exportScope;

    const blob = new Blob(['\uFEFF', createCsv(PLAYER_STATS_CSV_COLUMNS, rows)], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `touchline-${matchdayId}-${scopeSlug}-stats-template.csv`;
    link.click();
    URL.revokeObjectURL(url);
    setLocalNotice(
      `Exported ${rows.length} player-fixture rows (${targetFixtures.length} ${targetFixtures.length === 1 ? 'match' : 'matches'}). Give this CSV to ChatGPT to fill stats, then import the completed file back here.`,
    );
  }

  async function copyPromptForChatGpt() {
    try {
      await navigator.clipboard.writeText(CHATGPT_PROMPT_TEMPLATE);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2500);
    } catch {
      setLocalNotice(CHATGPT_PROMPT_TEMPLATE);
    }
  }

  async function previewCsvFile(file?: File) {
    if (!file || !db) return;
    const firestore = db;
    setImporting(true);
    setLocalNotice('');
    setCsvFileName(file.name);
    setPreviewRows([]);
    try {
      const parsed = parseCsv(await file.text());
      if (parsed.length < 2)
        throw new Error('The CSV contains a header but no player-fixture rows.');
      const headers = parsed[0].map((header) => header.trim());
      const duplicateHeaders = headers.filter((header, index) => headers.indexOf(header) !== index);
      if (duplicateHeaders.length)
        throw new Error(`The CSV repeats a column: ${duplicateHeaders[0]}.`);
      const missingHeaders = PLAYER_STATS_CSV_COLUMNS.filter((column) => !headers.includes(column));
      if (missingHeaders.length)
        throw new Error(
          `This is not a TOUCHLINE player statistics CSV. Missing columns: ${missingHeaders.join(', ')}.`,
        );

      const playerById = new Map(playersList.map((player) => [player.id, player]));
      const fixtureById = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
      const seen = new Set<string>();
      const staged = parsed.slice(1).map((cells, index): CsvPreviewRow => {
        const value = (column: string) => {
          const columnIndex = headers.indexOf(column);
          return columnIndex >= 0 ? (cells[columnIndex] ?? '') : '';
        };
        const playerId = value('player_id').trim();
        const fixtureId = value('fixture_id').trim();
        const player = playerById.get(playerId);
        const fixture = fixtureById.get(fixtureId);
        const errors: string[] = [];
        const missing: string[] = [];
        const key = `${playerId}\u0000${fixtureId}`;
        if (cells.length !== headers.length)
          errors.push(`Row has ${cells.length} cells; expected ${headers.length}.`);
        if (!playerId) errors.push('player_id is blank.');
        if (!fixtureId) errors.push('fixture_id is blank.');
        if (playerId && !player) errors.push('player_id does not match a registered player.');
        if (fixtureId && !fixture) errors.push('fixture_id is not in the selected gameweek.');
        if (playerId && fixtureId && seen.has(key))
          errors.push('Duplicate player_id + fixture_id row.');
        if (playerId && fixtureId) seen.add(key);

        if (player && fixture) {
          const home = normalizeClub(fixture.homeTeamName);
          const away = normalizeClub(fixture.awayTeamName);
          const playerClub = normalizeClub(player.club);
          if (playerClub !== home && playerClub !== away)
            errors.push(
              'The registered player club does not belong to either team in this fixture.',
            );
          if (normalizeClub(value('team_name')) !== playerClub)
            errors.push('team_name does not match the registered player club.');
          if (value('player_name').trim() !== player.name)
            errors.push('player_name does not match player_id.');
          if (
            normalizeClub(value('home_team')) !== home ||
            normalizeClub(value('away_team')) !== away
          )
            errors.push('home_team or away_team does not match fixture_id.');
          const csvDateValue = value('match_date').trim();
          const fixtureDate = csvDate(fixture.date);
          const day = (dateValue: string) => {
            const date = new Date(dateValue);
            return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
          };
          if (!csvDateValue || !fixtureDate || day(csvDateValue) !== day(fixtureDate))
            errors.push('match_date does not match fixture_id.');
        }

        const positionValue = value('player_position').trim() as Position;
        if (!csvPositions.includes(positionValue))
          errors.push('player_position must be GK, DEF, MID or FWD.');

        const statValues: Partial<PlayerMatchStats> = {};
        for (const [csvColumn, statField] of Object.entries(csvNumberFields) as Array<
          [keyof typeof csvNumberFields, (typeof csvNumberFields)[keyof typeof csvNumberFields]]
        >) {
          const raw = value(csvColumn).trim();
          if (!raw) {
            missing.push(csvColumn);
            continue;
          }
          if (!/^\d+$/.test(raw)) {
            errors.push(`${csvColumn} must be a non-negative whole number.`);
            continue;
          }
          const number = Number(raw);
          if (
            !Number.isSafeInteger(number) ||
            (statField === 'minutes' && number > 130) ||
            (statField === 'bonusPoints' && number > 3) ||
            (statField !== 'minutes' && statField !== 'bonusPoints' && number > 99) ||
            (statField === 'bonusPoints' && !bonusPointOptions.includes(number))
          ) {
            errors.push(
              statField === 'bonusPoints'
                ? `${csvColumn} must be 0 or one of the configured bonus point values (${bonusPointOptions.join(', ')}).`
                : `${csvColumn} is outside the supported range.`,
            );
            continue;
          }
          statValues[statField] = number;
        }
        const redCardValue = value('red_card_type').trim() as RedCardType;
        if (!redCardValue) missing.push('red_card_type');
        else if (!csvRedCardTypes.includes(redCardValue))
          errors.push('red_card_type must be none, straight or second-yellow.');

        let stats: PlayerMatchStats | undefined;
        let breakdown: ReturnType<typeof calculatePlayerMatchPoints> | undefined;
        if (
          player &&
          fixture &&
          positionValue &&
          csvPositions.includes(positionValue) &&
          redCardValue &&
          csvRedCardTypes.includes(redCardValue) &&
          !errors.length &&
          !missing.length
        ) {
          stats = {
            ...makeBlankStats(player, fixtureId, matchdayId),
            ...statValues,
            positionAtMatch: positionValue,
            redCardType: redCardValue,
          };
          breakdown = calculatePlayerMatchPoints(stats, scoring);
        }
        return {
          rowNumber: index + 2,
          playerId,
          fixtureId,
          playerName: player?.name ?? (value('player_name').trim() || 'Unknown player'),
          teamName: player?.club ?? (value('team_name').trim() || 'Unknown club'),
          fixtureLabel: fixture
            ? `${fixture.homeTeamName ?? 'Home'} vs ${fixture.awayTeamName ?? 'Away'}${csvDate(fixture.date) ? ` · ${csvDate(fixture.date).slice(0, 10)}` : ''}`
            : `Unknown fixture (${fixtureId || 'missing ID'})`,
          statsSummary: [
            `min=${value('minutes').trim() || '—'}`,
            `g=${value('goals').trim() || '—'}`,
            `a=${value('assists').trim() || '—'}`,
            `gc=${value('goals_conceded').trim() || '—'}`,
            `sv=${value('saves').trim() || '—'}`,
            `bps=${value('bonus_points').trim() || '—'}`,
            `yc=${value('yellow_cards').trim() || '—'}`,
            `rc=${value('red_card_type').trim() || '—'}`,
          ].join(' · '),
          stats,
          breakdown,
          missing,
          errors,
          existing: false,
        };
      });

      const validFixtureIds = [
        ...new Set(
          staged
            .filter((row) => row.fixtureId && fixtureById.has(row.fixtureId))
            .map((row) => row.fixtureId),
        ),
      ];
      const existingKeys = new Set<string>();
      await Promise.all(
        validFixtureIds.map(async (fixtureId) => {
          const [statsSnapshot, bonusesSnapshot] = await Promise.all([
            getDocs(collection(firestore, 'footballFixtures', fixtureId, 'playerStats')),
            getDocs(collection(firestore, 'footballFixtures', fixtureId, 'playerBonuses')),
          ]);
          for (const row of statsSnapshot.docs) existingKeys.add(`${row.id}\u0000${fixtureId}`);
          for (const row of bonusesSnapshot.docs) existingKeys.add(`${row.id}\u0000${fixtureId}`);
        }),
      );
      const rows = staged
        .map((row) => ({
          ...row,
          existing: existingKeys.has(`${row.playerId}\u0000${row.fixtureId}`),
        }))
        // Surface flagged rows and point-scoring players at the top of the preview.
        .sort((a, b) => {
          const aProblem = a.errors.length + a.missing.length > 0 ? 1 : 0;
          const bProblem = b.errors.length + b.missing.length > 0 ? 1 : 0;
          if (aProblem !== bProblem) return bProblem - aProblem;
          const aPts = a.breakdown?.total ?? -999;
          const bPts = b.breakdown?.total ?? -999;
          if (aPts !== bPts) return bPts - aPts;
          return a.rowNumber - b.rowNumber;
        });

      setPreviewRows(rows);
      const flagged = rows.filter((row) => row.errors.length || row.missing.length).length;
      setLocalNotice(
        flagged
          ? `${rows.length} rows previewed. ${flagged} need review; fix flagged rows before submitting.`
          : `${rows.length} rows verified. Review calculated points below and click Submit CSV to update gameweek player scores.`,
      );
    } catch (error) {
      setPreviewRows([]);
      setLocalNotice(error instanceof Error ? error.message : 'Could not read the statistics CSV.');
    } finally {
      setImporting(false);
      if (csvInput.current) csvInput.current.value = '';
    }
  }

  /** Save imported CSV fixture stats AND automatically calculate + update gameweek scores. */
  async function submitCsvAndCalculateGameweek() {
    if (!db || !auth?.currentUser || !previewRows.length) return;
    if (
      previewRows.some(
        (row) => row.errors.length || row.missing.length || !row.stats || !row.breakdown,
      )
    ) {
      setLocalNotice('Resolve every flagged row and re-import the CSV before submitting.');
      return;
    }

    const firestore = db;
    const adminUid = auth.currentUser.uid;
    setImporting(true);
    setLocalNotice('');
    try {
      const fixtureIds = [...new Set(previewRows.map((row) => row.fixtureId))];
      const existingStats: Record<string, Record<string, unknown>> = {};
      const existingBonuses: Record<string, Record<string, unknown>> = {};
      await Promise.all(
        fixtureIds.map(async (fixtureId) => {
          const [statsSnapshot, bonusesSnapshot] = await Promise.all([
            getDocs(collection(firestore, 'footballFixtures', fixtureId, 'playerStats')),
            getDocs(collection(firestore, 'footballFixtures', fixtureId, 'playerBonuses')),
          ]);
          statsSnapshot.docs.forEach((row) => {
            existingStats[`${row.id}\u0000${fixtureId}`] = row.data();
          });
          bonusesSnapshot.docs.forEach((row) => {
            existingBonuses[`${row.id}\u0000${fixtureId}`] = row.data();
          });
        }),
      );

      // Save each imported row's stats, bonus points, and audit log (150 rows = 450 ops per batch).
      const chunkSize = 150;
      for (let offset = 0; offset < previewRows.length; offset += chunkSize) {
        const chunk = previewRows.slice(offset, offset + chunkSize);
        const batch = writeBatch(firestore);
        for (const row of chunk) {
          const stats = row.stats!;
          const breakdown = row.breakdown!;
          const { bonusPoints, ...matchStats } = stats;
          const key = `${row.playerId}\u0000${row.fixtureId}`;
          batch.set(
            doc(firestore, 'footballFixtures', row.fixtureId, 'playerStats', row.playerId),
            {
              ...matchStats,
              bonusPoints: deleteField(),
              pointBreakdown: breakdown,
              totalPoints: breakdown.total,
              scoringVersion: scoring.scoringVersion,
              calculatedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
              updatedBy: adminUid,
            },
            { merge: true },
          );
          batch.set(
            doc(firestore, 'footballFixtures', row.fixtureId, 'playerBonuses', row.playerId),
            {
              playerId: row.playerId,
              fixtureId: row.fixtureId,
              matchdayId,
              bonusPoints,
              updatedAt: serverTimestamp(),
              updatedBy: adminUid,
            },
            { merge: true },
          );
          batch.set(doc(collection(firestore, 'matchdays', matchdayId, 'scoreAudit')), {
            action: 'fixture-player-stats-csv-imported',
            fixtureId: row.fixtureId,
            playerId: row.playerId,
            csvFileName,
            csvRowNumber: row.rowNumber,
            previous: {
              ...(existingStats[key] ?? {}),
              bonusPoints:
                existingBonuses[key]?.bonusPoints ?? existingStats[key]?.bonusPoints ?? null,
            },
            next: stats,
            actorUid: adminUid,
            createdAt: serverTimestamp(),
          });
        }
        await batch.commit();
      }

      // Immediately aggregate across ALL fixtures in the gameweek that now have saved stats
      // (supports incremental per-match imports or single full-gameweek CSV imports).
      const eligibleFixtures = fixtures.filter(
        (fixture) => fixture.status?.toUpperCase() !== 'CANCELLED',
      );
      const fixtureStats = (
        await Promise.all(
          eligibleFixtures.map(async (fixture) => {
            const [statsSnapshot, bonusesSnapshot] = await Promise.all([
              getDocs(collection(firestore, 'footballFixtures', fixture.id, 'playerStats')),
              getDocs(collection(firestore, 'footballFixtures', fixture.id, 'playerBonuses')),
            ]);
            if (statsSnapshot.empty) return null;
            const bonuses = Object.fromEntries(
              bonusesSnapshot.docs.map((row) => [row.id, row.data()]),
            );
            return {
              id: fixture.id,
              stats: statsSnapshot.docs
                .map((row) => {
                  const player = playersList.find((candidate) => candidate.id === row.id);
                  if (!player) return undefined;
                  return parseStats(
                    { ...row.data(), ...bonuses[row.id] },
                    player,
                    fixture.id,
                    matchdayId,
                  );
                })
                .filter((row): row is PlayerMatchStats => Boolean(row)),
            };
          }),
        )
      ).filter((entry): entry is { id: string; stats: PlayerMatchStats[] } => Boolean(entry));

      const activePlayers = playersList.filter((player) => player.active);
      const calculated = calculateGameweekPlayerScores(fixtureStats, activePlayers, scoring);
      const progress = {
        importedMatches: fixtureStats.length,
        totalMatches: eligibleFixtures.length,
      };
      await onCalculated(calculated, progress);
      await refreshImportedCounts(firestore, fixtures);

      const savedCount = previewRows.length;
      const playedCount = Object.values(calculated).filter((row) => row.played).length;
      const remaining = Math.max(0, eligibleFixtures.length - fixtureStats.length);
      setPreviewRows([]);
      setLocalNotice(
        published
          ? `Submitted ${savedCount} CSV rows (${fixtureStats.length}/${eligibleFixtures.length} matches) and updated live leaderboard scores (${playedCount} played).${remaining > 0 ? ` ${remaining} remaining match(es) can be imported anytime later.` : ''}`
          : remaining > 0
            ? `Submitted ${savedCount} CSV rows (${fixtureStats.length}/${eligibleFixtures.length} matches imported, ${playedCount} played). You can publish these live match points now and upload the remaining ${remaining} match(es) later.`
            : `Submitted ${savedCount} CSV rows across all ${eligibleFixtures.length} matches (${playedCount} played). Click Preview & publish when ready.`,
      );
    } catch (error) {
      setLocalNotice(
        error instanceof Error ? error.message : 'Could not submit the CSV statistics.',
      );
    } finally {
      setImporting(false);
    }
  }

  const nonCancelledFixtures = fixtures.filter(
    (fixture) => fixture.status?.toUpperCase() !== 'CANCELLED',
  );
  const pendingFixturesCount = nonCancelledFixtures.filter(
    (fixture) => (importedFixtureCounts[fixture.id] ?? 0) === 0,
  ).length;
  const importedFixturesCount = nonCancelledFixtures.length - pendingFixturesCount;

  return (
    <section className="admin-card fixture-stats-card">
      <div className="card-heading">
        <div>
          <h3>Gameweek CSV Export &amp; Import</h3>
          <p>
            Export the full gameweek or an individual match template, ask ChatGPT to fill match stats,
            then import the completed CSV to automatically calculate all player gameweek points.
          </p>
        </div>
      </div>

      {!matchdayId ? (
        <p className="muted">Select a gameweek above to export or import match statistics.</p>
      ) : loading && !fixtures.length ? (
        <p className="muted">Loading gameweek fixtures…</p>
      ) : !fixtures.length ? (
        <p className="muted">
          No fixtures are linked to this gameweek yet. Sync fixtures in API data sync first.
        </p>
      ) : (
        <>
          <div className="fixture-csv-controls">
            <div className="fixture-stats-controls">
              <label>
                Export scope
                <select
                  value={exportScope}
                  onChange={(event) => setExportScope(event.target.value)}
                  disabled={loading || importing}
                >
                  <option value="ALL">
                    Full gameweek — {matchdayName ?? matchdayId} ({fixtures.length}{' '}
                    {fixtures.length === 1 ? 'match' : 'matches'})
                  </option>
                  {importedFixturesCount > 0 && pendingFixturesCount > 0 && (
                    <option value="PENDING">
                      Remaining pending matches ({pendingFixturesCount}{' '}
                      {pendingFixturesCount === 1 ? 'match' : 'matches'})
                    </option>
                  )}
                  {fixtures.map((fixture) => {
                    const count = importedFixtureCounts[fixture.id] ?? 0;
                    return (
                      <option key={fixture.id} value={fixture.id}>
                        {fixture.homeTeamName ?? 'Home'} vs {fixture.awayTeamName ?? 'Away'}
                        {fixture.date
                          ? ` · ${new Date(fixture.date).toLocaleDateString('en-IN')}`
                          : ''}
                        {count > 0 ? ` (${count} stats imported)` : ''}
                      </option>
                    );
                  })}
                </select>
              </label>
            </div>
            <div>
              <button
                type="button"
                className="button secondary small"
                disabled={loading || importing || !fixtures.length}
                onClick={downloadCsvTemplate}
              >
                <Download size={14} />{' '}
                {exportScope === 'ALL'
                  ? 'Export Gameweek CSV'
                  : exportScope === 'PENDING'
                    ? 'Export Pending Matches CSV'
                    : 'Export Match CSV'}
              </button>
              <button
                type="button"
                className="button secondary small"
                onClick={() => void copyPromptForChatGpt()}
              >
                <Copy size={14} /> {copiedPrompt ? 'Prompt copied!' : 'Copy ChatGPT prompt'}
              </button>
              <button
                type="button"
                className="button small"
                disabled={loading || importing}
                onClick={() => csvInput.current?.click()}
              >
                <FileUp size={14} /> {importing ? 'Importing…' : 'Import completed CSV'}
              </button>
              <input
                ref={csvInput}
                className="fixture-csv-file-input"
                type="file"
                accept=".csv,text/csv"
                aria-label="Import completed player statistics CSV"
                onChange={(event) => void previewCsvFile(event.target.files?.[0])}
              />
            </div>
          </div>

          <div className="fixture-import-status-pills">
            {fixtures.map((fixture) => {
              const count = importedFixtureCounts[fixture.id] ?? 0;
              const isSelected = exportScope === fixture.id;
              return (
                <button
                  type="button"
                  key={fixture.id}
                  onClick={() => setExportScope(fixture.id)}
                  title={`Click to select ${fixture.homeTeamName ?? 'Home'} vs ${fixture.awayTeamName ?? 'Away'} in Export scope`}
                  className={`fixture-status-pill ${count > 0 ? 'imported' : ''}${isSelected ? ' selected' : ''}`}
                >
                  {fixture.homeTeamName ?? 'Home'} vs {fixture.awayTeamName ?? 'Away'}:{' '}
                  <b>{count > 0 ? `${count} rows saved` : 'Pending'}</b>
                </button>
              );
            })}
          </div>

          {published && (
            <p className="validation-copy">
              This gameweek is live. You can still export &amp; import remaining matches (or
              updated CSVs) right here — submitting automatically recalculates cumulative gameweek
              totals and updates the live leaderboard.
            </p>
          )}

          {notice && <p className="notice">{notice}</p>}

          {previewRows.length > 0 && (
            <div className="fixture-csv-preview">
              <div className="fixture-csv-preview-heading">
                <div>
                  <strong>CSV Preview · {csvFileName}</strong>
                  <small>
                    {previewRows.length} rows ·{' '}
                    {previewRows.filter((row) => row.breakdown && (row.stats?.minutes ?? 0) > 0).length}{' '}
                    played · {previewRows.filter((row) => row.existing).length} existing rows will update
                  </small>
                </div>
                <button
                  type="button"
                  className="button secondary small"
                  disabled={importing}
                  onClick={() => setPreviewRows([])}
                >
                  Clear preview
                </button>
              </div>
              <div className="fixture-csv-preview-list">
                {previewRows.map((row) => {
                  const problems = [
                    ...row.errors,
                    ...(row.missing.length ? [`Missing: ${row.missing.join(', ')}`] : []),
                  ];
                  return (
                    <div
                      className={`fixture-csv-preview-row ${problems.length ? 'needs-review' : 'ready'}`}
                      key={`${row.rowNumber}-${row.playerId}-${row.fixtureId}`}
                    >
                      <span className="fixture-csv-preview-status">
                        {problems.length ? 'Review required' : 'Ready'}
                      </span>
                      <span>
                        <strong>{row.playerName}</strong>
                        <small>
                          {row.teamName} · {row.fixtureLabel} · CSV row {row.rowNumber}
                        </small>
                        <small className="fixture-csv-preview-stat-summary">{row.statsSummary}</small>
                      </span>
                      <span className="fixture-csv-preview-points">
                        {row.breakdown ? `${row.breakdown.total} pts` : '— pts'}
                        {row.existing && <small>replaces existing stats</small>}
                        {row.breakdown && (
                          <small className="fixture-csv-preview-breakdown">
                            {Object.entries(row.breakdown)
                              .filter(
                                ([category, points]) =>
                                  category !== 'total' &&
                                  category !== 'defensiveActions' &&
                                  points !== 0,
                              )
                              .map(
                                ([category, points]) =>
                                  `${category} ${points > 0 ? '+' : ''}${points}`,
                              )
                              .join(' · ') || 'No scoring events'}
                          </small>
                        )}
                      </span>
                      {problems.length > 0 && (
                        <small className="fixture-csv-preview-problems">{problems.join(' ')}</small>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="fixture-csv-preview-footer">
                <span>
                  {published
                    ? 'Submitting saves match stats and updates the live published leaderboard scores immediately.'
                    : 'Submitting saves match stats and updates gameweek scores automatically.'}
                </span>
                <button
                  type="button"
                  className="button small"
                  disabled={
                    importing ||
                    previewRows.some(
                      (row) =>
                        row.errors.length || row.missing.length || !row.stats || !row.breakdown,
                    )
                  }
                  onClick={() => void submitCsvAndCalculateGameweek()}
                >
                  {importing
                    ? 'Submitting & calculating…'
                    : published
                      ? 'Submit CSV & update live scores'
                      : 'Submit CSV & update gameweek scores'}{' '}
                  <Check size={14} />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
