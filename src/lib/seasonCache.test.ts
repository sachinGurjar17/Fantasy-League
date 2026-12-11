import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetDoc = vi.fn();
const mockGetDocs = vi.fn();

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  getDoc: (...args: unknown[]) => mockGetDoc(...args),
  getDocs: (...args: unknown[]) => mockGetDocs(...args),
}));

import { clearClientCache } from './clientCache';
import {
  invalidateSeasonCache,
  invalidateSquadCache,
  loadAllMatchdaysCached,
  loadSeasonConfigCached,
  normalizeMatchdayRecord,
  toMillisOrNull,
} from './seasonCache';

describe('seasonCache', () => {
  beforeEach(() => {
    clearClientCache();
    mockGetDoc.mockReset();
    mockGetDocs.mockReset();
  });

  it('converts Firestore Timestamps, serialized timestamps, Dates, and numbers to epoch ms', () => {
    expect(toMillisOrNull(1700000000000)).toBe(1700000000000);
    expect(toMillisOrNull(new Date('2026-12-10T10:00:00Z'))).toBe(
      Date.parse('2026-12-10T10:00:00Z'),
    );
    expect(toMillisOrNull({ toMillis: () => 1700000005000 })).toBe(1700000005000);
    expect(toMillisOrNull({ seconds: 1700000010, nanoseconds: 0 })).toBe(1700000010000);
    expect(toMillisOrNull(undefined)).toBeNull();
  });

  it('normalizes matchdays to plain serializable objects sorted by number and caches repeat loads', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'gw_10',
          data: () => ({
            number: 10,
            name: 'Gameweek 10',
            status: 'draft',
            deadline: { toMillis: () => Date.parse('2026-12-15T12:00:00Z') },
            freeTransfersGranted: true,
          }),
        },
        {
          id: 'gw_9',
          data: () => ({
            number: 9,
            name: 'Gameweek 9',
            status: 'published',
            publishedAt: { toMillis: () => Date.parse('2026-12-09T18:00:00Z') },
            lastPublishedAt: { toMillis: () => Date.parse('2026-12-10T08:00:00Z') },
          }),
        },
      ],
    });

    const first = await loadAllMatchdaysCached({} as never);
    const second = await loadAllMatchdaysCached({} as never);

    expect(mockGetDocs).toHaveBeenCalledTimes(1);
    expect(first.map((m) => m.id)).toEqual(['gw_9', 'gw_10']);
    expect(first[0]?.versionTag).toBe(String(Date.parse('2026-12-10T08:00:00Z')));
    expect(first[1]?.freeTransfersGranted).toBe(true);
    expect(second).toEqual(first);

    invalidateSeasonCache();
    await loadAllMatchdaysCached({} as never);
    expect(mockGetDocs).toHaveBeenCalledTimes(2);
  });

  it('caches config/season and clears user squad prefixes selectively', async () => {
    mockGetDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({
        currentMatchdayId: 'gw_10',
        maxPlayersPerClub: 3,
        updatedAt: { toMillis: () => 1700000000000 },
      }),
    });

    const cfg1 = await loadSeasonConfigCached({} as never);
    const cfg2 = await loadSeasonConfigCached({} as never);

    expect(mockGetDoc).toHaveBeenCalledTimes(1);
    expect(cfg1.currentMatchdayId).toBe('gw_10');
    expect(cfg1.updatedAt).toBe(1700000000000);
    expect(cfg2).toEqual(cfg1);

    const normalized = normalizeMatchdayRecord('gw_1', { number: 1, status: 'draft' });
    expect(normalized.name).toBe('gw_1');
    expect(normalized.publishedLabel).toBe('—');

    invalidateSquadCache('user_1');
    const cfgAfterSquadInvalidation = await loadSeasonConfigCached({} as never);
    expect(cfgAfterSquadInvalidation).toEqual(cfg1);
    expect(mockGetDoc).toHaveBeenCalledTimes(1);
  });
});
