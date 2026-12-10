const STORAGE_PREFIX = 'touchline-cache:';

type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

const memoryCache = new Map<string, CacheEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();

function readSessionCache<T>(key: string, nowMs: number): T | undefined {
  try {
    if (typeof sessionStorage === 'undefined') return undefined;
    const raw = sessionStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.expiresAt !== 'number' || parsed.expiresAt <= nowMs) {
      sessionStorage.removeItem(STORAGE_PREFIX + key);
      return undefined;
    }
    return parsed.value;
  } catch {
    return undefined;
  }
}

function writeSessionCache<T>(key: string, entry: CacheEntry<T>): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(entry));
  } catch {
    // Ignore storage quota or restricted browser contexts cleanly.
  }
}

/**
 * Returns cached data from memory or `sessionStorage` when fresh; otherwise deduplicates
 * concurrent calls (such as React StrictMode double-mounts) and stores the result.
 */
export async function getCachedOrFetch<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  nowMs = Date.now(),
): Promise<T> {
  const mem = memoryCache.get(key) as CacheEntry<T> | undefined;
  if (mem && mem.expiresAt > nowMs) {
    return mem.value;
  }

  const stored = readSessionCache<T>(key, nowMs);
  if (stored !== undefined) {
    memoryCache.set(key, { value: stored, expiresAt: nowMs + ttlMs });
    return stored;
  }

  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }

  const promise = fetcher()
    .then((value) => {
      const entry: CacheEntry<T> = { value, expiresAt: Date.now() + ttlMs };
      memoryCache.set(key, entry);
      writeSessionCache(key, entry);
      inFlight.delete(key);
      return value;
    })
    .catch((err) => {
      inFlight.delete(key);
      throw err;
    });

  inFlight.set(key, promise);
  return promise;
}

/** Stores a value directly in both memory and `sessionStorage`. */
export function setCachedValue<T>(key: string, value: T, ttlMs: number): void {
  const entry: CacheEntry<T> = { value, expiresAt: Date.now() + ttlMs };
  memoryCache.set(key, entry);
  writeSessionCache(key, entry);
}

/** Invalidates all cache entries whose key starts with `prefix`. */
export function invalidateCachePrefix(prefix: string): void {
  for (const key of memoryCache.keys()) {
    if (key.startsWith(prefix)) memoryCache.delete(key);
  }
  for (const key of inFlight.keys()) {
    if (key.startsWith(prefix)) inFlight.delete(key);
  }
  try {
    if (typeof sessionStorage === 'undefined') return;
    const fullPrefix = STORAGE_PREFIX + prefix;
    const keysToRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(fullPrefix)) keysToRemove.push(k);
    }
    keysToRemove.forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // Ignore restricted sessionStorage errors.
  }
}

/** Clears the entire client cache (primarily for tests or manual resets). */
export function clearClientCache(): void {
  memoryCache.clear();
  inFlight.clear();
  invalidateCachePrefix('');
}
