import test from 'node:test';
import assert from 'node:assert/strict';
import { cachedFetch, clearSwrCache, invalidateSwrPrefix } from './swrCache.ts';

test('cachedFetch returns cached value within TTL and dedupes concurrent calls', async () => {
  clearSwrCache();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return { count: calls };
  };

  const [a, b] = await Promise.all([
    cachedFetch('vocab:list:all:', fetcher, 5_000),
    cachedFetch('vocab:list:all:', fetcher, 5_000),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a, { count: 1 });
  assert.deepEqual(b, { count: 1 });

  const c = await cachedFetch('vocab:list:all:', fetcher, 5_000);
  assert.equal(calls, 1);
  assert.deepEqual(c, { count: 1 });
});

test('invalidateSwrPrefix clears matching keys without touching others', async () => {
  clearSwrCache();
  let vCalls = 0;
  let rCalls = 0;
  await cachedFetch('vocab:review', async () => ++vCalls, 5_000);
  await cachedFetch('readings', async () => ++rCalls, 5_000);

  invalidateSwrPrefix('vocab:');

  assert.equal(await cachedFetch('vocab:review', async () => ++vCalls, 5_000), 2);
  assert.equal(await cachedFetch('readings', async () => ++rCalls, 5_000), 1);
});

test('clearSwrCache prevents stale in-flight request from polluting new session', async () => {
  clearSwrCache();
  let resolveOld!: (v: string) => void;
  const oldReq = cachedFetch(
    'placement:status',
    () =>
      new Promise<string>((resolve) => {
        resolveOld = resolve;
      }),
    5_000
  );

  // User logs out and switches account while oldReq is still in flight.
  clearSwrCache();
  resolveOld('user-a-data');
  await oldReq;

  const fresh = await cachedFetch('placement:status', async () => 'user-b-data', 5_000);
  assert.equal(fresh, 'user-b-data');
});
