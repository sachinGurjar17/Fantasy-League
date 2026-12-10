import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import type { Firestore } from 'firebase/firestore';
import type { MatchPointBreakdown, Position, Squad } from '../types';
import {
  calculateSeasonRows,
  type BaseScore,
  type SeasonRow,
} from './fantasyScoring';
import { normalizeSeasonRules, snapshotRules } from './seasonConfig';

export type PublishedPlayerScore = {
  playerId: string;
  matchdayId: string;
  points: number;
  played: boolean;
  position?: Position;
  breakdown?: MatchPointBreakdown;
};

export type PublishedMatchdayData = {
  id: string;
  number: number;
  name: string;
  published: string;
  scoresByPlayer: Record<string, PublishedPlayerScore>;
  squadByUid: Record<string, Squad>;
  deductionByUid: Record<string, number>;
};

export type PlayerAggregateStats = {
  totalPoints: number;
  latestGwPoints: number;
  latestGwNumber: number;
  latestGwName: string;
  latestPlayed: boolean;
  latestBreakdown?: MatchPointBreakdown;
  perGameweek: Record<string, PublishedPlayerScore>;
};

/** Load published matchdays (sorted newest first) along with published player scores. */
export async function fetchPublishedMatchdayPlayerScores(firestore: Firestore): Promise<{
  matchdays: Array<{
    id: string;
    number: number;
    name: string;
    published: string;
    scoresByPlayer: Record<string, PublishedPlayerScore>;
  }>;
  byPlayer: Record<string, PlayerAggregateStats>;
}> {
  const matchdaySnap = await getDocs(
    query(collection(firestore, 'matchdays'), where('status', '==', 'published')),
  );
  const sortedDocs = [...matchdaySnap.docs].sort(
    (a, b) => Number(b.data().number ?? 0) - Number(a.data().number ?? 0),
  );

  const matchdays = await Promise.all(
    sortedDocs.map(async (md) => {
      const data = md.data();
      const scoreSnap = await getDocs(collection(firestore, 'matchdays', md.id, 'scores'));
      const scoresByPlayer: Record<string, PublishedPlayerScore> = {};
      scoreSnap.docs.forEach((d) => {
        const v = d.data();
        if (typeof v.points === 'number' && typeof v.played === 'boolean') {
          scoresByPlayer[d.id] = {
            playerId: d.id,
            matchdayId: md.id,
            points: v.points,
            played: v.played,
            ...(v.positionAtGameweek ? { position: v.positionAtGameweek as Position } : {}),
            ...(v.breakdown ? { breakdown: v.breakdown as MatchPointBreakdown } : {}),
          };
        }
      });
      return {
        id: md.id,
        number: Number(data.number ?? 0),
        name: String(data.name ?? `Gameweek ${data.number ?? ''}`).trim(),
        published:
          data.publishedAt
            ?.toDate?.()
            .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) ??
          'Published',
        scoresByPlayer,
      };
    }),
  );

  const byPlayer: Record<string, PlayerAggregateStats> = {};
  const latest = matchdays[0];
  for (const md of matchdays) {
    for (const [playerId, entry] of Object.entries(md.scoresByPlayer)) {
      if (!byPlayer[playerId]) {
        const latestEntry = latest?.scoresByPlayer[playerId];
        byPlayer[playerId] = {
          totalPoints: 0,
          latestGwPoints: latestEntry?.points ?? 0,
          latestGwNumber: latest?.number ?? md.number,
          latestGwName: latest?.name ?? md.name,
          latestPlayed: latestEntry?.played ?? false,
          latestBreakdown: latestEntry?.breakdown,
          perGameweek: {},
        };
      }
      byPlayer[playerId].totalPoints += entry.points;
      byPlayer[playerId].perGameweek[md.id] = entry;
    }
  }

  return { matchdays, byPlayer };
}

/** Load all published matchdays, public squads, transfer hits, and derived season rows. */
export async function fetchLeagueScoringSnapshot(firestore: Firestore): Promise<{
  seasonRows: SeasonRow[];
  matchdays: PublishedMatchdayData[];
  playerStatsById: Record<string, PlayerAggregateStats>;
}> {
  const [squadSnap, matchdaySnap, configSnap] = await Promise.all([
    getDocs(query(collection(firestore, 'squads'), where('published', '==', true))),
    getDocs(query(collection(firestore, 'matchdays'), where('status', '==', 'published'))),
    getDoc(doc(firestore, 'config', 'season')),
  ]);

  const sortedMatchdays = [...matchdaySnap.docs].sort(
    (a, b) => Number(b.data().number ?? 0) - Number(a.data().number ?? 0),
  );
  const seasonRules = normalizeSeasonRules(configSnap.data() ?? {});
  const rulesByMatchday = Object.fromEntries(
    sortedMatchdays.map((md) => [md.id, snapshotRules(md.data().rulesSnapshot, seasonRules)]),
  );
  const matchdayNumbers = Object.fromEntries(
    sortedMatchdays.map((md) => [md.id, Number(md.data().number ?? 0)]),
  );

  const matchdays: PublishedMatchdayData[] = await Promise.all(
    sortedMatchdays.map(async (md) => {
      const data = md.data();
      const [scores, snapshots, transfers] = await Promise.all([
        getDocs(collection(firestore, 'matchdays', md.id, 'scores')),
        getDocs(collection(firestore, 'matchdays', md.id, 'squads')),
        getDocs(collection(firestore, 'matchdays', md.id, 'transfers')),
      ]);
      const scoresByPlayer: Record<string, PublishedPlayerScore> = {};
      scores.docs.forEach((d) => {
        const v = d.data();
        if (typeof v.points === 'number' && typeof v.played === 'boolean') {
          scoresByPlayer[d.id] = {
            playerId: d.id,
            matchdayId: md.id,
            points: v.points,
            played: v.played,
            ...(v.positionAtGameweek ? { position: v.positionAtGameweek as Position } : {}),
            ...(v.breakdown ? { breakdown: v.breakdown as MatchPointBreakdown } : {}),
          };
        }
      });
      const squadByUid: Record<string, Squad> = {};
      snapshots.docs.forEach((d) => {
        const v = d.data();
        if (v.published === true && Array.isArray(v.playerIds)) {
          squadByUid[d.id] = v as Squad;
        }
      });
      const deductionByUid: Record<string, number> = {};
      transfers.docs.forEach((d) => {
        const v = d.data();
        if (typeof v.pointsDeduction === 'number' && v.pointsDeduction > 0) {
          deductionByUid[d.id] = v.pointsDeduction;
        }
      });
      return {
        id: md.id,
        number: Number(data.number ?? 0),
        name: String(data.name ?? `Gameweek ${data.number ?? ''}`).trim(),
        published:
          data.publishedAt
            ?.toDate?.()
            .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) ??
          'Published',
        scoresByPlayer,
        squadByUid,
        deductionByUid,
      };
    }),
  );

  const playerStatsById: Record<string, PlayerAggregateStats> = {};
  const latest = matchdays[0];
  for (const md of matchdays) {
    for (const [playerId, entry] of Object.entries(md.scoresByPlayer)) {
      if (!playerStatsById[playerId]) {
        const latestEntry = latest?.scoresByPlayer[playerId];
        playerStatsById[playerId] = {
          totalPoints: 0,
          latestGwPoints: latestEntry?.points ?? 0,
          latestGwNumber: latest?.number ?? md.number,
          latestGwName: latest?.name ?? md.name,
          latestPlayed: latestEntry?.played ?? false,
          latestBreakdown: latestEntry?.breakdown,
          perGameweek: {},
        };
      }
      playerStatsById[playerId].totalPoints += entry.points;
      playerStatsById[playerId].perGameweek[md.id] = entry;
    }
  }

  if (!matchdays.some((m) => Object.keys(m.scoresByPlayer).length > 0)) {
    return { seasonRows: [], matchdays, playerStatsById };
  }

  const scoreMap: Record<string, Record<string, BaseScore>> = Object.fromEntries(
    matchdays.map((m) => [
      m.id,
      Object.fromEntries(
        Object.entries(m.scoresByPlayer).map(([pid, s]) => [
          pid,
          { points: s.points, played: s.played, ...(s.position ? { position: s.position } : {}) },
        ]),
      ),
    ]),
  );
  const squadsByMatchday = Object.fromEntries(matchdays.map((m) => [m.id, m.squadByUid]));
  const deductionsByMatchday = Object.fromEntries(matchdays.map((m) => [m.id, m.deductionByUid]));

  const initialMatchdayNumberByUid: Record<string, number> = {};
  const squads = squadSnap.docs
    .map((d) => {
      const data = d.data();
      if (typeof data.initialMatchdayNumber === 'number') {
        initialMatchdayNumberByUid[d.id] = data.initialMatchdayNumber;
      }
      return {
        uid: d.id,
        squad: data as Squad,
        username: String(data.username ?? '').trim(),
      };
    })
    .filter((squad) => squad.username);

  const seasonRows = calculateSeasonRows(squads, scoreMap, seasonRules, rulesByMatchday, {
    squadsByMatchday,
    deductionsByMatchday,
    matchdayNumbers,
    initialMatchdayNumberByUid,
  });

  return { seasonRows, matchdays, playerStatsById };
}

/** Format a MatchPointBreakdown into compact human-readable score tags. */
export function formatPointBreakdown(breakdown?: MatchPointBreakdown): string[] {
  if (!breakdown) return [];
  const labels: Array<[keyof MatchPointBreakdown, string]> = [
    ['appearance', 'App'],
    ['goals', 'Goals'],
    ['assists', 'Assists'],
    ['cleanSheet', 'CS'],
    ['saves', 'Saves'],
    ['penaltiesSaved', 'Pen Save'],
    ['defensiveContributions', 'DefCon'],
    ['bonus', 'Bonus'],
    ['goalsConceded', 'GC'],
    ['yellowCards', 'YC'],
    ['redCard', 'RC'],
    ['ownGoals', 'OG'],
    ['penaltiesMissed', 'Pen Miss'],
  ];
  const tags: string[] = [];
  for (const [key, label] of labels) {
    const val = breakdown[key];
    if (typeof val === 'number' && val !== 0) {
      tags.push(`${label} ${val > 0 ? '+' : ''}${val}`);
    }
  }
  return tags;
}
