import { randomUUID } from 'node:crypto';
import kvs from '@forge/kvs';

/**
 * Stored values with a version that only ever goes up. Forge may run two invocations for
 * the same user at once, in separate processes, so a plain read-then-write can lose data.
 *
 * Each version is first written to its own key with FAIL_IF_EXISTS. Forge accepts that write
 * once, so of two writers who read the same version only one succeeds. That write is the
 * commit. The main key is a copy for fast reads; if it lags behind, readers follow the
 * version keys forward. For that the chain must never break, and no version may be claimed
 * twice, so version keys are never deleted. Old ones are reduced to a pointer.
 */
interface Stored<T> {
  version: number;
  /** Null marks a deleted document. The version stays, so an old writer cannot bring it back. */
  value: T | null;
  writer: string;
  /** Set on a pointer: the content is gone, and this newer version existed when it was removed. */
  continueAt?: number;
}

/** Newest versions that keep their content. */
const KEPT_VERSIONS = 10;

const versionKey = (key: string, version: number): string => `${key}:v:${version}`;

/** Follows the version keys from a copy of any age to the newest version. */
async function findLatest<T>(key: string, from: Stored<T>): Promise<Stored<T>> {
  let latest = from;
  for (;;) {
    const next = await kvs.get<Stored<T>>(versionKey(key, latest.continueAt ?? latest.version + 1));
    if (next) latest = next;
    else if (latest.continueAt === undefined) return latest;
    else throw new Error(`Version ${latest.continueAt} of a stored document is missing`);
  }
}

export async function readDocument<T>(key: string): Promise<{ version: number; value: T | null }> {
  const copy = (await kvs.get<Stored<T>>(key)) ?? { version: 0, value: null, writer: '' };
  const { version, value } = await findLatest(key, copy);
  return { version, value };
}

/**
 * Brings the main key up to date. This may run late, when others have already saved newer
 * versions, so it writes the newest one and looks again afterwards.
 */
async function refreshMainKey<T>(key: string, committed: Stored<T>): Promise<void> {
  let latest = await findLatest(key, committed);
  for (;;) {
    await kvs.set(key, latest);
    const newer = await findLatest(key, latest);
    if (newer.version === latest.version) return;
    latest = newer;
  }
}

/**
 * Saves `value` as the version after `readVersion`. Returns false if someone else already did.
 * With `erasePast`, the content of older versions is removed as well.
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
    await refreshMainKey(key, next);
    const oldest = Math.max(1, next.version - KEPT_VERSIONS);
    const newestToReduce = erasePast ? next.version - 1 : next.version - KEPT_VERSIONS;
    for (let version = oldest; version <= newestToReduce; version += 1) {
      const pointer: Stored<T> = { version, value: null, writer: next.writer, continueAt: next.version };
      await kvs.set(versionKey(key, version), pointer);
    }
  } catch (error) {
    // Already committed. The next reader finds it through the version key.
    console.error('Could not refresh a stored copy', error);
  }
  return true;
}
