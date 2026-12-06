import { useEffect, useMemo, useRef, useState } from 'react';
import { Calculator, Check, Download, FileUp, Save } from 'lucide-react';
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
import { isCompletedFixture } from '../../lib/gameweeks';
import { createCsv, parseCsv, PLAYER_STATS_CSV_COLUMNS } from '../../lib/playerStatsCsv';

type Fixture = {
  id: string;
  fantasyMatchdayId?: string;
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
type NumberField = (typeof numberFields)[number];

const fieldLabels: Record<NumberField, string> = {
  minutes: 'MIN',
  goals: 'G',
  assists: 'A',
  goalsConceded: 'GC',
  saves: 'SV',
  penaltiesSaved: 'PS',
  penaltiesMissed: 'PM',
  yellowCards: 'YC',
  ownGoals: 'OG',
  clearances: 'CLR',
  blocks: 'BLK',
  interceptions: 'INT',
  tackles: 'TKL',
  ballRecoveries: 'REC',
  bonusPoints: 'BPS',
};

function normalizeClub(value?: string) {
  return (value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/north east/g, 'northeast')
    .replace(/\b(fc|sc|super giant)\b/g, '')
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

export function FixtureStatsPanel({
  matchdayId,
  published,
  playersList,
  onCalculated,
}: {
  matchdayId: string;
  published: boolean;
  playersList: Player[];
  onCalculated: (scores: Record<string, GameweekPlayerScore>) => Promise<void>;
}) {
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [selectedFixtureId, setSelectedFixtureId] = useState('');
  const [values, setValues] = useState<Record<string, PlayerMatchStats>>({});
  const [scoring, setScoring] = useState<FootballScoring>(DEFAULT_FOOTBALL_SCORING);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [calculating, setCalculating] = useState(false);
  const [previewRows, setPreviewRows] = useState<CsvPreviewRow[]>([]);
  const [csvFileName, setCsvFileName] = useState('');
  const [importing, setImporting] = useState(false);
  const [notice, setLocalNotice] = useState('');
  const csvInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setPreviewRows([]);
    setCsvFileName('');
    setLocalNotice('');
    if (!db || !matchdayId) {
      setFixtures([]);
      setSelectedFixtureId('');
      return;
    }
    let active = true;
    setLoading(true);
    Promise.all([
      getDocs(
        query(collection(db, 'footballFixtures'), where('fantasyMatchdayId', '==', matchdayId)),
      ),
      getDoc(doc(db, 'config', 'footballScoring')),
    ])
      .then(([fixtureSnapshot, scoringSnapshot]) => {
        if (!active) return;
        const rows = fixtureSnapshot.docs
          .map((snapshot) => ({ id: snapshot.id, ...snapshot.data() }) as Fixture)
          .sort((left, right) => (left.date ?? '').localeCompare(right.date ?? ''));
        setFixtures(rows);
        setSelectedFixtureId((current) =>
          rows.some((fixture) => fixture.id === current) ? current : (rows[0]?.id ?? ''),
        );
        setScoring(
          normalizeFootballScoring(scoringSnapshot.exists() ? scoringSnapshot.data() : {}),
        );
      })
      .catch((error) => {
        console.error('Could not load fixtures for scoring', error);
        if (active)
          setLocalNotice('Could not load the fixtures or scoring settings for this gameweek.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [matchdayId]);

  const selectedFixture = fixtures.find((fixture) => fixture.id === selectedFixtureId);
  const bonusPointOptions = useMemo(
    () =>
      [...new Set([0, ...Object.values(scoring.bonusPointsByRank)])].sort(
        (left, right) => right - left,
      ),
    [scoring.bonusPointsByRank],
  );
  const fixturePlayers = useMemo(() => {
    if (!selectedFixture) return [];
    const home = normalizeClub(selectedFixture.homeTeamName);
    const away = normalizeClub(selectedFixture.awayTeamName);
    return playersList
      .filter((player) => {
        const club = normalizeClub(player.club);
        return player.active && (club === home || club === away);
      })
      .sort(
        (left, right) => left.club.localeCompare(right.club) || left.name.localeCompare(right.name),
      );
  }, [playersList, selectedFixture]);

  useEffect(() => {
    if (!db || !selectedFixtureId || !matchdayId) {
      setValues({});
      return;
    }
    let active = true;
    setLoading(true);
    Promise.all([
      getDocs(collection(db, 'footballFixtures', selectedFixtureId, 'playerStats')),
      getDocs(collection(db, 'footballFixtures', selectedFixtureId, 'playerBonuses')),
    ])
      .then(([snapshot, bonusSnapshot]) => {
        if (!active) return;
        const bonuses = Object.fromEntries(bonusSnapshot.docs.map((row) => [row.id, row.data()]));
        const byId: Record<string, PlayerMatchStats> = {};
        snapshot.docs.forEach((row) => {
          const player = playersList.find((candidate) => candidate.id === row.id);
          if (player)
            byId[row.id] = parseStats(
              { ...row.data(), ...bonuses[row.id] },
              player,
              selectedFixtureId,
              matchdayId,
            );
        });
        setValues(byId);
      })
      .catch((error) => {
        console.error('Could not load fixture player statistics', error);
        if (active) setLocalNotice('Could not load the saved player statistics for this fixture.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedFixtureId, matchdayId, playersList]);

  function playerStats(player: Player) {
    return values[player.id] ?? makeBlankStats(player, selectedFixtureId, matchdayId);
  }

  function updateNumber(player: Player, field: NumberField, value: number) {
    setValues((previous) => ({
      ...previous,
      [player.id]: { ...playerStats(player), [field]: value },
    }));
  }

  function updateRedCard(player: Player, redCardType: RedCardType) {
    setValues((previous) => ({
      ...previous,
      [player.id]: { ...playerStats(player), redCardType },
    }));
  }

  function updatePosition(player: Player, positionAtMatch: Position) {
    setValues((previous) => ({
      ...previous,
      [player.id]: { ...playerStats(player), positionAtMatch },
    }));
  }

  function downloadGameweekTemplate() {
    const rows = fixtures.flatMap((fixture) => {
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

    const blob = new Blob(['\uFEFF', createCsv(PLAYER_STATS_CSV_COLUMNS, rows)], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `touchline-${matchdayId}-player-stats-template.csv`;
    link.click();
    URL.revokeObjectURL(url);
    setLocalNotice(
      `Downloaded a template with ${rows.length} player-fixture rows. Fill every statistics column; enter 0 where an event did not occur.`,
    );
  }

  async function previewCsvFile(file?: File) {
    if (!file || !db || published) return;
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
        const playerId = value('player_id');
        const fixtureId = value('fixture_id');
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

        if (fixture && fixture.fantasyMatchdayId !== matchdayId)
          errors.push('Fixture is not linked to the selected gameweek.');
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
            ...Object.keys(csvNumberFields).map(
              (column) => `${column}=${value(column).trim() || '—'}`,
            ),
            `red_card_type=${value('red_card_type').trim() || '—'}`,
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
      const rows = staged.map((row) => ({
        ...row,
        existing: existingKeys.has(`${row.playerId}\u0000${row.fixtureId}`),
      }));
      setPreviewRows(rows);
      const flagged = rows.filter((row) => row.errors.length || row.missing.length).length;
      setLocalNotice(
        flagged
          ? `${rows.length} rows previewed. ${flagged} need review; incomplete or unverified rows cannot be saved.`
          : `${rows.length} rows verified. Review the calculated points and confirm before saving.`,
      );
    } catch (error) {
      setPreviewRows([]);
      setLocalNotice(error instanceof Error ? error.message : 'Could not read the statistics CSV.');
    } finally {
      setImporting(false);
      if (csvInput.current) csvInput.current.value = '';
    }
  }

  async function confirmCsvImport() {
    if (!db || !auth?.currentUser || published || !previewRows.length) return;
    if (
      previewRows.some(
        (row) => row.errors.length || row.missing.length || !row.stats || !row.breakdown,
      )
    ) {
      setLocalNotice('Resolve every flagged row and import the completed CSV again before saving.');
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
      const existingCount = previewRows.filter(
        (row) =>
          existingStats[`${row.playerId}\u0000${row.fixtureId}`] ||
          existingBonuses[`${row.playerId}\u0000${row.fixtureId}`],
      ).length;
      const confirmation = existingCount
        ? `This CSV will save ${previewRows.length} player-fixture rows and replace existing statistics and calculated match points for ${existingCount} rows. Other rows and gameweek score drafts will remain unchanged. Continue?`
        : `This CSV will save ${previewRows.length} verified player-fixture rows. Gameweek score drafts will remain unchanged until you recalculate them. Continue?`;
      if (!window.confirm(confirmation)) return;

      // Each row writes player stats, separate bonus points, and an audit entry.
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

      setValues((previous) => {
        const next = { ...previous };
        for (const row of previewRows) {
          if (row.fixtureId === selectedFixtureId && row.stats) next[row.playerId] = row.stats;
        }
        return next;
      });
      const savedCount = previewRows.length;
      setPreviewRows([]);
      setLocalNotice(
        `Imported ${savedCount} player-fixture rows. Existing gameweek score drafts are unchanged; calculate the gameweek again to update them.`,
      );
    } catch (error) {
      setLocalNotice(
        error instanceof Error ? error.message : 'Could not import the statistics CSV.',
      );
    } finally {
      setImporting(false);
    }
  }

  async function saveFixtureStats() {
    if (!db || !auth?.currentUser || !selectedFixture || published) return;
    const firestore = db;
    const adminUid = auth.currentUser.uid;
    setSaving(true);
    setLocalNotice('');
    try {
      const [previousStatsSnapshot, previousBonusesSnapshot] = await Promise.all([
        getDocs(collection(firestore, 'footballFixtures', selectedFixture.id, 'playerStats')),
        getDocs(collection(firestore, 'footballFixtures', selectedFixture.id, 'playerBonuses')),
      ]);
      const previousStats = Object.fromEntries(
        previousStatsSnapshot.docs.map((row) => [row.id, row.data()]),
      );
      const previousBonuses = Object.fromEntries(
        previousBonusesSnapshot.docs.map((row) => [row.id, row.data()]),
      );
      const batch = writeBatch(firestore);
      const rows = fixturePlayers.map((player) => playerStats(player));
      rows.forEach((stats) => {
        const { bonusPoints, ...matchStats } = stats;
        batch.set(
          doc(firestore, 'footballFixtures', selectedFixture.id, 'playerStats', stats.playerId),
          {
            ...matchStats,
            bonusPoints: deleteField(),
            pointBreakdown: deleteField(),
            totalPoints: deleteField(),
            scoringVersion: deleteField(),
            calculatedAt: deleteField(),
            updatedAt: serverTimestamp(),
            updatedBy: adminUid,
          },
          { merge: true },
        );
        batch.set(
          doc(firestore, 'footballFixtures', selectedFixture.id, 'playerBonuses', stats.playerId),
          {
            fixtureId: selectedFixture.id,
            matchdayId,
            playerId: stats.playerId,
            bonusPoints,
            updatedAt: serverTimestamp(),
            updatedBy: adminUid,
          },
          { merge: true },
        );
      });
      const auditRef = doc(collection(firestore, 'matchdays', matchdayId, 'scoreAudit'));
      batch.set(auditRef, {
        action: 'fixture-player-stats-saved',
        fixtureId: selectedFixture.id,
        changes: Object.fromEntries(
          rows.map((stats) => [
            stats.playerId,
            {
              previous: {
                ...(previousStats[stats.playerId] ?? {}),
                bonusPoints:
                  previousBonuses[stats.playerId]?.bonusPoints ??
                  previousStats[stats.playerId]?.bonusPoints ??
                  0,
              },
              next: stats,
            },
          ]),
        ),
        actorUid: adminUid,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      setValues(Object.fromEntries(rows.map((stats) => [stats.playerId, stats])));
      setLocalNotice(`Saved statistics for ${rows.length} players in this fixture.`);
    } catch (error) {
      setLocalNotice(error instanceof Error ? error.message : 'Could not save fixture statistics.');
    } finally {
      setSaving(false);
    }
  }

  async function calculateGameweek() {
    if (!db || !auth?.currentUser || published || !fixtures.length) return;
    const firestore = db;
    const adminUid = auth.currentUser.uid;
    setCalculating(true);
    setLocalNotice('');
    try {
      const scoredFixtures = fixtures.filter(
        (fixture) =>
          isCompletedFixture(fixture.status) && fixture.status?.toUpperCase() !== 'CANCELLED',
      );
      if (!scoredFixtures.length) {
        setLocalNotice('No completed fixtures are available to calculate yet.');
        return;
      }
      const fixtureStats = await Promise.all(
        scoredFixtures.map(async (fixture) => {
          const [statsSnapshot, bonusSnapshot] = await Promise.all([
            getDocs(collection(firestore, 'footballFixtures', fixture.id, 'playerStats')),
            getDocs(collection(firestore, 'footballFixtures', fixture.id, 'playerBonuses')),
          ]);
          const savedIds = new Set(statsSnapshot.docs.map((row) => row.id));
          const savedBonusIds = new Set(bonusSnapshot.docs.map((row) => row.id));
          const bonuses = Object.fromEntries(bonusSnapshot.docs.map((row) => [row.id, row.data()]));
          const expectedPlayers = playersList.filter((player) => {
            const club = normalizeClub(player.club);
            return (
              player.active &&
              (club === normalizeClub(fixture.homeTeamName) ||
                club === normalizeClub(fixture.awayTeamName))
            );
          });
          const missingPlayers = expectedPlayers.filter(
            (player) => !savedIds.has(player.id) || !savedBonusIds.has(player.id),
          );
          if (missingPlayers.length)
            throw new Error(
              `${fixture.homeTeamName ?? 'Home'} vs ${fixture.awayTeamName ?? 'Away'}: save stats for all ${expectedPlayers.length} active roster players first (${missingPlayers.length} missing).`,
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
      );
      const activePlayers = playersList.filter((player) => player.active);
      const calculated = calculateGameweekPlayerScores(fixtureStats, activePlayers, scoring);
      const breakdownWrites = fixtureStats.flatMap((fixture) =>
        fixture.stats.map((stats) => ({
          playerId: stats.playerId,
          fixtureId: fixture.id,
          breakdown: calculatePlayerMatchPoints(stats, scoring),
        })),
      );
      for (let offset = 0; offset < breakdownWrites.length; offset += 450) {
        const batch = writeBatch(firestore);
        breakdownWrites.slice(offset, offset + 450).forEach((row) => {
          batch.set(
            doc(firestore, 'footballFixtures', row.fixtureId, 'playerStats', row.playerId),
            {
              pointBreakdown: row.breakdown,
              totalPoints: row.breakdown.total,
              scoringVersion: scoring.scoringVersion,
              calculatedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
              updatedBy: adminUid,
            },
            { merge: true },
          );
        });
        await batch.commit();
      }
      await onCalculated(calculated);
      setLocalNotice(
        `Calculated ${activePlayers.length} player gameweek scores from ${fixtureStats.length} completed fixtures.`,
      );
    } catch (error) {
      setLocalNotice(
        error instanceof Error ? error.message : 'Could not calculate gameweek scores.',
      );
    } finally {
      setCalculating(false);
    }
  }

  const statusText = selectedFixture
    ? `${selectedFixture.homeTeamName ?? 'Home'} ${selectedFixture.homeGoals ?? '–'} – ${selectedFixture.awayGoals ?? '–'} ${selectedFixture.awayTeamName ?? 'Away'} · ${selectedFixture.status ?? 'status unknown'}`
    : '';

  return (
    <section className="admin-card fixture-stats-card">
      <div className="card-heading">
        <div>
          <h3>Fixture player statistics</h3>
          <p>
            Enter individual match data. GOAL API currently supplies team statistics, so unavailable
            player metrics must be reviewed and entered here. Save each completed fixture before
            calculating the gameweek.
          </p>
        </div>
      </div>
      {!matchdayId ? (
        <p className="muted">Select a gameweek to enter player match statistics.</p>
      ) : loading && !fixtures.length ? (
        <p className="muted">Loading fixtures…</p>
      ) : !fixtures.length ? (
        <p className="muted">
          No fixture records are linked to this gameweek; manual gameweek scores remain available
          below.
        </p>
      ) : (
        <>
          <div className="fixture-csv-controls">
            <p>
              Export the IDs for this gameweek, fill every stat field, and import for a validated
              points preview. Enter 0 when there was no event; use none, straight or second-yellow
              for red_card_type. Leave player_id and fixture_id unchanged.
            </p>
            <div>
              <button
                className="button secondary small"
                disabled={published || loading || importing || !fixtures.length}
                onClick={downloadGameweekTemplate}
              >
                Download Gameweek CSV Template <Download size={14} />
              </button>
              <button
                className="button secondary small"
                disabled={published || loading || importing}
                onClick={() => csvInput.current?.click()}
              >
                Import completed CSV <FileUp size={14} />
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
          <div className="fixture-stats-controls">
            <label>
              Fixture
              <select
                value={selectedFixtureId}
                onChange={(event) => setSelectedFixtureId(event.target.value)}
                disabled={published}
              >
                {fixtures.map((fixture) => (
                  <option key={fixture.id} value={fixture.id}>
                    {fixture.homeTeamName ?? 'Home'} vs {fixture.awayTeamName ?? 'Away'}
                    {fixture.date ? ` · ${new Date(fixture.date).toLocaleDateString('en-IN')}` : ''}
                  </option>
                ))}
              </select>
            </label>
            <span className="muted">{statusText}</span>
          </div>
          <p className="fixture-stats-help">
            MIN = minutes; GC = goals conceded while on pitch; SV = saves; PS = penalty saves; CLR /
            BLK / INT / TKL / REC = defensive actions; BPS = manual bonus points (0–3). For a
            second-yellow dismissal, enter the first caution under YC and select second yellow under
            RC so the dismissal is counted once.
          </p>
          {previewRows.length > 0 && (
            <div className="fixture-csv-preview">
              <div className="fixture-csv-preview-heading">
                <div>
                  <strong>CSV preview · {csvFileName}</strong>
                  <small>
                    {previewRows.length} rows · {previewRows.filter((row) => row.existing).length}{' '}
                    existing rows may be replaced · blank statistics remain unresolved
                  </small>
                </div>
                <button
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
                        {row.existing && <small>will replace existing stats</small>}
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
                  Points are a per-fixture preview. Importing does not change the saved gameweek
                  scores.
                </span>
                <button
                  className="button small"
                  disabled={
                    importing ||
                    published ||
                    previewRows.some(
                      (row) =>
                        row.errors.length || row.missing.length || !row.stats || !row.breakdown,
                    )
                  }
                  onClick={() => void confirmCsvImport()}
                >
                  {importing ? 'Processing CSV…' : 'Confirm and save CSV rows'} <Check size={14} />
                </button>
              </div>
            </div>
          )}
          {fixturePlayers.length ? (
            <div className="fixture-player-stats-table" aria-label="Player match statistics">
              <div className="fixture-player-stats-head">
                <span>PLAYER</span>
                <span>POS</span>
                {numberFields.map((field) => (
                  <span key={field} title={field}>
                    {fieldLabels[field]}
                  </span>
                ))}
                <span>RC</span>
              </div>
              {fixturePlayers.map((player) => {
                const stats = playerStats(player);
                return (
                  <div className="fixture-player-stats-row" key={player.id}>
                    <strong title={`${player.club} · ${stats.positionAtMatch}`}>
                      <span>{player.name}</span>
                      <small>
                        {player.club} · {stats.positionAtMatch}
                      </small>
                    </strong>
                    <select
                      aria-label={`Position at match for ${player.name}`}
                      value={stats.positionAtMatch}
                      disabled={published || loading}
                      onChange={(event) => updatePosition(player, event.target.value as Position)}
                    >
                      {csvPositions.map((position) => (
                        <option key={position} value={position}>
                          {position}
                        </option>
                      ))}
                    </select>
                    {numberFields.map((field) =>
                      field === 'bonusPoints' ? (
                        <select
                          key={field}
                          value={stats.bonusPoints}
                          aria-label={`${fieldLabels[field]} for ${player.name}`}
                          disabled={published || loading}
                          onChange={(event) =>
                            updateNumber(player, field, Number(event.target.value))
                          }
                        >
                          {bonusPointOptions.map((points) => {
                            const ranks = Object.entries(scoring.bonusPointsByRank)
                              .filter(([, value]) => value === points)
                              .map(([rank]) => rank);
                            return (
                              <option key={points} value={points}>
                                {points === 0
                                  ? '0'
                                  : `+${points}${ranks.length ? ` · ${ranks.join('/')}` : ''}`}
                              </option>
                            );
                          })}
                        </select>
                      ) : (
                        <input
                          key={field}
                          type="number"
                          min="0"
                          max={field === 'minutes' ? 130 : 99}
                          step="1"
                          value={stats[field]}
                          aria-label={`${fieldLabels[field]} for ${player.name}`}
                          disabled={published || loading}
                          onChange={(event) =>
                            updateNumber(player, field, Number(event.target.value))
                          }
                        />
                      ),
                    )}
                    <select
                      aria-label={`Red card type for ${player.name}`}
                      value={stats.redCardType}
                      disabled={published || loading}
                      onChange={(event) => updateRedCard(player, event.target.value as RedCardType)}
                    >
                      <option value="none">—</option>
                      <option value="straight">Straight</option>
                      <option value="second-yellow">2nd yellow</option>
                    </select>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="muted">Could not match active players to this fixture’s club names.</p>
          )}
          {notice && <div className="form-message">{notice}</div>}
          <div className="fixture-stats-actions">
            <span>{fixturePlayers.length} players · saves and calculations are draft-only</span>
            <div>
              <button
                className="button secondary small"
                disabled={saving || published || !fixturePlayers.length}
                onClick={() => void saveFixtureStats()}
              >
                {saving ? 'Saving…' : 'Save fixture stats'} <Save size={14} />
              </button>
              <button
                className="button small"
                disabled={calculating || published || !fixtures.length}
                onClick={() => void calculateGameweek()}
              >
                {calculating ? 'Calculating…' : 'Calculate gameweek scores'}{' '}
                <Calculator size={14} />
              </button>
            </div>
          </div>
          {published && (
            <p className="fixture-published-lock">
              <Check size={14} /> Published gameweek scoring is locked. Unpublish with confirmation
              before correcting it.
            </p>
          )}
        </>
      )}
    </section>
  );
}
