interface CacheEntry {
  data: unknown;
  ts: number;
}

const MAX_ENTRIES = 120;
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();
let epoch = 0;

function trimCache(): void {
  while (cache.size > MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

export function cachedFetch<T>(
  key: string,
  fetcher: () => Promise<T>,
  ttlMs: number
): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < ttlMs) {
    // Refresh insertion order for lightweight LRU eviction.
    cache.delete(key);
    cache.set(key, hit);
    return Promise.resolve(hit.data as T);
  }

  const pending = inflight.get(key);
  if (pending) {
    return pending as Promise<T>;
  }

  const reqEpoch = epoch;
  const promise = fetcher()
    .then((data) => {
      if (reqEpoch === epoch) {
        cache.set(key, { data, ts: Date.now() });
        trimCache();
      }
      return data;
    })
    .finally(() => {
      if (inflight.get(key) === promise) {
        inflight.delete(key);
      }
    });

  inflight.set(key, promise);
  return promise;
}

export function invalidateSwrPrefix(...prefixes: string[]): void {
  for (const key of Array.from(cache.keys())) {
    if (prefixes.some((p) => key === p || key.startsWith(p))) {
      cache.delete(key);
    }
  }
  for (const key of Array.from(inflight.keys())) {
    if (prefixes.some((p) => key === p || key.startsWith(p))) {
      inflight.delete(key);
    }
  }
}

export function clearSwrCache(): void {
  epoch += 1;
  cache.clear();
  inflight.clear();
}
