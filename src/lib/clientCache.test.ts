import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearClientCache,
  getCachedOrFetch,
  invalidateCachePrefix,
  setCachedValue,
} from './clientCache';

describe('clientCache', () => {
  beforeEach(() => {
    clearClientCache();
  });

  it('deduplicates concurrent in-flight requests and caches subsequent reads within TTL', async () => {
    const fetcher = vi.fn(async () => ({ items: [1, 2, 3] }));

    const [a, b] = await Promise.all([
      getCachedOrFetch('catalog:players', 60_000, fetcher),
      getCachedOrFetch('catalog:players', 60_000, fetcher),
    ]);
    const c = await getCachedOrFetch('catalog:players', 60_000, fetcher);

    expect(a).toEqual({ items: [1, 2, 3] });
    expect(b).toEqual({ items: [1, 2, 3] });
    expect(c).toEqual({ items: [1, 2, 3] });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('re-fetches after prefix invalidation or TTL expiration', async () => {
    let version = 1;
    const fetcher = vi.fn(async () => ({ version: version++ }));

    const first = await getCachedOrFetch('scores:gw_9:v1', 60_000, fetcher, 1000);
    expect(first).toEqual({ version: 1 });

    invalidateCachePrefix('scores:gw_9');
    const second = await getCachedOrFetch('scores:gw_9:v1', 60_000, fetcher, 2000);
    expect(second).toEqual({ version: 2 });
    expect(fetcher).toHaveBeenCalledTimes(2);

    setCachedValue('ttl:test', 'fresh', 500);
    const expired = await getCachedOrFetch('ttl:test', 500, async () => 'refetched', Date.now() + 1000);
    expect(expired).toBe('refetched');
  });
});
