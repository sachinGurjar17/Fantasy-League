import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import type { MatchPointBreakdown, Player, Position } from '../types';
import { getCachedOrFetch, invalidateCachePrefix, setCachedValue } from './clientCache';
import { uniquePlayers } from './playerIdentity';

const CATALOG_TTL_MS = 5 * 60 * 1000;
const PUBLISHED_SCORES_TTL_MS = 15 * 60 * 1000;

export type PublicFixtureSummary = {
  id: string;
  date?: string;
  status?: string;
  round?: string;
  season?: string;
  fantasyMatchdayId?: string;
  gameweekNumber?: number;
  homeTeamName?: string;
  awayTeamName?: string;
  homeBadge?: string;
  awayBadge?: string;
  homeGoals?: number;
  awayGoals?: number;
};

export type CompactPublishedScore = {
  points: number;
  played: boolean;
  position?: Position;
  breakdown?: Partial<MatchPointBreakdown>;
};

function playerFromRecord(id: string, value: Record<string, unknown>): Player | null {
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const club = typeof value.club === 'string' ? value.club.trim() : '';
  const position = value.position;
  const price = Number(value.price);
  const goalApi =
    value.goalApi && typeof value.goalApi === 'object' && !Array.isArray(value.goalApi)
      ? (value.goalApi as Record<string, unknown>)
      : {};
  const topLevelImageUrl = typeof value.imageUrl === 'string' ? value.imageUrl.trim() : '';
  const nestedImageUrl = typeof goalApi.imageUrl === 'string' ? goalApi.imageUrl.trim() : '';
  const imageUrl = (topLevelImageUrl || nestedImageUrl) || undefined;
  if (
    !name ||
    !club ||
    !['GK', 'DEF', 'MID', 'FWD'].includes(String(position)) ||
    !Number.isFinite(price) ||
    price <= 0
  ) {
    return null;
  }
  return {
    id,
    name,
    club,
    position: position as Position,
    price,
    active: value.active === true,
    imageUrl,
    goalApiId:
      typeof value.goalApiId === 'string'
        ? value.goalApiId
        : typeof goalApi.id === 'string'
          ? goalApi.id
          : undefined,
    apiFootballId: typeof value.apiFootballId === 'string' ? value.apiFootballId : undefined,
    avatar: name
      .split(' ')
      .map((part) => part[0])
      .join('')
      .slice(0, 2),
  };
}

function toCompactPlayer(player: Player): Record<string, unknown> {
  return {
    id: player.id,
    name: player.name,
    club: player.club,
    position: player.position,
    price: player.price,
    active: true,
    ...(player.imageUrl ? { imageUrl: player.imageUrl } : {}),
    ...(player.goalApiId ? { goalApiId: player.goalApiId } : {}),
    ...(player.apiFootballId ? { apiFootballId: player.apiFootballId } : {}),
  };
}

/**
 * Loads active players via the 1-document `publicCatalog/players` bundle (with automatic
 * fallback to querying `players` if the bundle does not exist yet), cached per browser session.
 */
export async function loadActivePlayersCatalog(firestore: Firestore): Promise<Player[]> {
  return getCachedOrFetch('catalog:players', CATALOG_TTL_MS, async () => {
    try {
      const bundleSnap = await getDoc(doc(firestore, 'publicCatalog', 'players'));
      const data = bundleSnap.data();
      if (bundleSnap.exists() && Array.isArray(data?.items) && data.items.length > 0) {
        const bundled = uniquePlayers(
          data.items
            .map((item: unknown) => {
              if (!item || typeof item !== 'object') return null;
              const rec = item as Record<string, unknown>;
              return typeof rec.id === 'string' ? playerFromRecord(rec.id, rec) : null;
            })
            .filter((player): player is Player => player !== null && player.active),
        );
        if (bundled.length > 0) return bundled;
      }
    } catch {
      // Fallback transparently to per-document active players query.
    }

    const snapshot = await getDocs(
      query(collection(firestore, 'players'), where('active', '==', true)),
    );
    return uniquePlayers(
      snapshot.docs
        .map((document) => playerFromRecord(document.id, document.data()))
        .filter((player): player is Player => player !== null),
    );
  });
}

/**
 * Loads public fixtures via the 1-document `publicCatalog/fixtures` bundle (with automatic
 * fallback to querying `publicFixtures`), cached per browser session.
 */
export async function loadPublicFixturesCatalog(
  firestore: Firestore,
): Promise<PublicFixtureSummary[]> {
  return getCachedOrFetch('catalog:fixtures', CATALOG_TTL_MS, async () => {
    try {
      const bundleSnap = await getDoc(doc(firestore, 'publicCatalog', 'fixtures'));
      const data = bundleSnap.data();
      if (bundleSnap.exists() && Array.isArray(data?.items) && data.items.length > 0) {
        return (data.items as PublicFixtureSummary[]).filter(
          (fixture) => Boolean(fixture.date && Number.isFinite(Date.parse(fixture.date))),
        );
      }
    } catch {
      // Fallback transparently to publicFixtures collection query.
    }

    const snapshot = await getDocs(collection(firestore, 'publicFixtures'));
    return snapshot.docs
      .map((fixture) => ({ id: fixture.id, ...fixture.data() }) as PublicFixtureSummary)
      .filter((fixture) => Boolean(fixture.date && Number.isFinite(Date.parse(fixture.date))));
  });
}

/**
 * Loads published scores for one matchday via the 1-document `matchdays/{md}/summary/scores`
 * bundle (with automatic fallback to querying `matchdays/{md}/scores`), keyed by `versionTag`
 * so updates to published scores bust the cache automatically.
 */
export async function loadPublishedMatchdayScores(
  firestore: Firestore,
  matchdayId: string,
  versionTag?: string,
): Promise<Record<string, CompactPublishedScore>> {
  const key = `scores:${matchdayId}:${versionTag ?? 'default'}`;
  return getCachedOrFetch(key, PUBLISHED_SCORES_TTL_MS, async () => {
    try {
      const summarySnap = await getDoc(
        doc(firestore, 'matchdays', matchdayId, 'summary', 'scores'),
      );
      const data = summarySnap.data();
      if (summarySnap.exists() && data?.scores && typeof data.scores === 'object') {
        const result: Record<string, CompactPublishedScore> = {};
        for (const [playerId, raw] of Object.entries(data.scores as Record<string, unknown>)) {
          if (!raw || typeof raw !== 'object') continue;
          const v = raw as Record<string, unknown>;
          if (typeof v.points === 'number' && typeof v.played === 'boolean') {
            result[playerId] = {
              points: v.points,
              played: v.played,
              ...(v.position ? { position: v.position as Position } : {}),
              ...(v.breakdown ? { breakdown: v.breakdown as MatchPointBreakdown } : {}),
            };
          }
        }
        return result;
      }
    } catch {
      // Fallback transparently to subcollection read.
    }

    const scoreSnap = await getDocs(collection(firestore, 'matchdays', matchdayId, 'scores'));
    const byPlayer: Record<string, CompactPublishedScore> = {};
    scoreSnap.docs.forEach((d) => {
      const v = d.data();
      if (typeof v.points === 'number' && typeof v.played === 'boolean') {
        byPlayer[d.id] = {
          points: v.points,
          played: v.played,
          ...(v.positionAtGameweek ? { position: v.positionAtGameweek as Position } : {}),
          ...(v.breakdown ? { breakdown: v.breakdown as MatchPointBreakdown } : {}),
        };
      }
    });
    return byPlayer;
  });
}

/** Admin helper: writes `publicCatalog/players` from active players and refreshes local cache. */
export async function writePlayersCatalogBundle(
  firestore: Firestore,
  allPlayers: Player[],
): Promise<number> {
  const activeUnique = uniquePlayers(allPlayers.filter((player) => player.active));
  const items = activeUnique.map(toCompactPlayer);
  await setDoc(doc(firestore, 'publicCatalog', 'players'), {
    items,
    count: items.length,
    updatedAt: serverTimestamp(),
  });
  setCachedValue('catalog:players', activeUnique, CATALOG_TTL_MS);
  invalidateCachePrefix('league:snapshot');
  return items.length;
}

/** Admin helper: packs `publicFixtures` into the 1-doc `publicCatalog/fixtures` bundle. */
export async function writeFixturesCatalogBundle(firestore: Firestore): Promise<number> {
  const snapshot = await getDocs(collection(firestore, 'publicFixtures'));
  const items = snapshot.docs.map((d) => {
    const v = d.data();
    return {
      id: d.id,
      ...(typeof v.date === 'string' ? { date: v.date } : {}),
      ...(typeof v.status === 'string' ? { status: v.status } : {}),
      ...(typeof v.round === 'string' ? { round: v.round } : {}),
      ...(typeof v.season === 'string' ? { season: v.season } : {}),
      ...(typeof v.fantasyMatchdayId === 'string'
        ? { fantasyMatchdayId: v.fantasyMatchdayId }
        : {}),
      ...(typeof v.gameweekNumber === 'number' ? { gameweekNumber: v.gameweekNumber } : {}),
      ...(typeof v.homeTeamName === 'string' ? { homeTeamName: v.homeTeamName } : {}),
      ...(typeof v.awayTeamName === 'string' ? { awayTeamName: v.awayTeamName } : {}),
      ...(typeof v.homeBadge === 'string' ? { homeBadge: v.homeBadge } : {}),
      ...(typeof v.awayBadge === 'string' ? { awayBadge: v.awayBadge } : {}),
      ...(typeof v.homeGoals === 'number' ? { homeGoals: v.homeGoals } : {}),
      ...(typeof v.awayGoals === 'number' ? { awayGoals: v.awayGoals } : {}),
    };
  });
  await setDoc(doc(firestore, 'publicCatalog', 'fixtures'), {
    items,
    count: items.length,
    updatedAt: serverTimestamp(),
  });
  invalidateCachePrefix('catalog:fixtures');
  return items.length;
}

/** Admin helper: writes or removes `matchdays/{md}/summary/scores` for 1-read public score loading. */
export async function writePublishedScoresSummaryBundle(
  firestore: Firestore,
  matchdayId: string,
  scores: Record<string, CompactPublishedScore>,
): Promise<void> {
  await setDoc(doc(firestore, 'matchdays', matchdayId, 'summary', 'scores'), {
    matchdayId,
    scores,
    updatedAt: serverTimestamp(),
  });
  invalidateCachePrefix(`scores:${matchdayId}`);
  invalidateCachePrefix('league:snapshot');
}

/** Admin helper: deletes `matchdays/{md}/summary/scores` when unpublishing a gameweek. */
export async function clearPublishedScoresSummaryBundle(
  firestore: Firestore,
  matchdayId: string,
): Promise<void> {
  await deleteDoc(doc(firestore, 'matchdays', matchdayId, 'summary', 'scores')).catch(
    () => undefined,
  );
  invalidateCachePrefix(`scores:${matchdayId}`);
  invalidateCachePrefix('league:snapshot');
}

/** Admin helper: builds 1-doc bundles for active players, fixtures, and all published matchdays. */
export async function rebuildAllCatalogBundlesAdmin(
  firestore: Firestore,
  allPlayers: Player[],
): Promise<{ playersCount: number; fixturesCount: number; publishedGameweeks: number }> {
  const [playersCount, fixturesCount, matchdaysSnap] = await Promise.all([
    writePlayersCatalogBundle(firestore, allPlayers),
    writeFixturesCatalogBundle(firestore),
    getDocs(query(collection(firestore, 'matchdays'), where('status', '==', 'published'))),
  ]);

  let publishedGameweeks = 0;
  for (const md of matchdaysSnap.docs) {
    const scoreSnap = await getDocs(collection(firestore, 'matchdays', md.id, 'scores'));
    const scores: Record<string, CompactPublishedScore> = {};
    scoreSnap.docs.forEach((d) => {
      const v = d.data();
      if (typeof v.points === 'number' && typeof v.played === 'boolean') {
        scores[d.id] = {
          points: v.points,
          played: v.played,
          ...(v.positionAtGameweek ? { position: v.positionAtGameweek as Position } : {}),
          ...(v.breakdown ? { breakdown: v.breakdown as MatchPointBreakdown } : {}),
        };
      }
    });
    await writePublishedScoresSummaryBundle(firestore, md.id, scores);
    publishedGameweeks += 1;
  }

  return { playersCount, fixturesCount, publishedGameweeks };
}
