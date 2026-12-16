import { randomUUID } from 'node:crypto';
import kvs from '@forge/kvs';

/**
 * Stored values with a version that only ever goes up. Forge may run two invocations for
 * the same user at once, in separate processes, so a plain read-then-write can lose data.
 *
 * Each version is first written to its own key with FAIL_IF_EXISTS. Forge accepts that write
 * once, so of two writers who read the same version only one succeeds. That write is the
 * commit. The main key is a copy for fast reads; if it lags behind, readers follow the
 * version keys forward.
 */
interface Stored<T> {
  version: number;
  /** Null marks a deleted document. The version stays, so an old writer cannot bring it back. */
  value: T | null;
  writer: string;
}

/** Versions kept for readers and writers that still hold an older copy. */
const KEPT_VERSIONS = 10;

const versionKey = (key: string, version: number): string => `${key}:v:${version}`;

export async function readDocument<T>(key: string): Promise<{ version: number; value: T | null }> {
  let latest: { version: number; value: T | null } = (await kvs.get<Stored<T>>(key)) ?? { version: 0, value: null };
  for (;;) {
    const next = await kvs.get<Stored<T>>(versionKey(key, latest.version + 1));
    if (!next) return { version: latest.version, value: latest.value };
    latest = next;
  }
}

/**
 * Saves `value` as the version after `readVersion`. Returns false if someone else already did.
 * With `erasePast`, the content of older versions is removed as well. Their keys stay, because
 * a late writer could otherwise claim one of them again.
 */
export async function commitDocument<T>(
  key: string,
  readVersion: number,
  value: T | null,
  { erasePast = false } = {},
): Promise<boolean> {
  const next: Stored<T> = { version: readVersion + 1, value, writer: randomUUID() };
  const claim = versionKey(key, next.version);
  try {
    await kvs.set(claim, next, { keyPolicy: 'FAIL_IF_EXISTS' });
  } catch (error) {
    // The write may also have failed on the way back, so the stored writer decides.
    const winner = await kvs.get<Stored<T>>(claim);
    if (!winner) throw error;
    if (winner.writer !== next.writer) return false;
  }
  try {
    await kvs.set(key, next);
    if (next.version > KEPT_VERSIONS) await kvs.delete(versionKey(key, next.version - KEPT_VERSIONS));
    if (erasePast) {
      for (let version = Math.max(1, next.version - KEPT_VERSIONS + 1); version < next.version; version += 1) {
        await kvs.set(versionKey(key, version), { version, value: null, writer: next.writer } satisfies Stored<T>);
      }
    }
  } catch (error) {
    // Already committed. The next reader finds it through the version key.
    console.error('Could not refresh a stored copy', error);
  }
  return true;
}
