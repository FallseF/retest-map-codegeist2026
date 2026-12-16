import kvs from '@forge/kvs';
import type { CaseKind, CaseRecord } from '../engine';
import { AppError } from '../errors';

export interface CaseSummary {
  id: string;
  kind: CaseKind;
  title: string;
}

interface UserIndex {
  activeCaseId: string | null;
  cases: CaseSummary[];
}

const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
const CASE_ID = /^[A-Za-z0-9-]{1,40}$/;
const MAX_CASES = 20;
/** Forge KVS rejects values above 240 KiB. Stop earlier so a case can always be repaired. */
const MAX_CASE_BYTES = 200_000;

function requireAccount(accountId: string | undefined): string {
  if (!accountId || !ACCOUNT_ID.test(accountId)) {
    throw new AppError('NOT_SIGNED_IN', 'Retest Map needs a signed-in Atlassian account.');
  }
  return accountId;
}

/**
 * All keys carry the caller's account id, which must come from the Forge invocation
 * context. A case id that belongs to someone else therefore resolves to nothing.
 * Forge scopes KVS to the installation, so sites are separated as well.
 */
export class CaseStore {
  private readonly accountId: string;

  constructor(accountId: string | undefined) {
    this.accountId = requireAccount(accountId);
  }

  private indexKey(): string {
    return `user:${this.accountId}:index`;
  }

  private caseKey(caseId: string): string {
    return `user:${this.accountId}:case:${caseId}`;
  }

  async readIndex(): Promise<UserIndex> {
    return (await kvs.get<UserIndex>(this.indexKey())) ?? { activeCaseId: null, cases: [] };
  }

  async find(caseId: string): Promise<CaseRecord | undefined> {
    if (!CASE_ID.test(caseId)) return undefined;
    return kvs.get<CaseRecord>(this.caseKey(caseId));
  }

  async require(caseId: string): Promise<CaseRecord> {
    const record = await this.find(caseId);
    if (!record) throw new AppError('CASE_NOT_FOUND', `No case "${caseId}" exists for your account on this site.`);
    return record;
  }

  /** Writes the case, lists it once, and makes it the active case. */
  async save(record: CaseRecord): Promise<CaseRecord> {
    if (Buffer.byteLength(JSON.stringify(record), 'utf8') > MAX_CASE_BYTES) {
      throw new AppError('CASE_TOO_LARGE', 'This case is full. Start a new case for further tests.');
    }
    const index = await this.readIndex();
    const known = index.cases.some((entry) => entry.id === record.id);
    if (!known && index.cases.length >= MAX_CASES) {
      throw new AppError('INVALID_INPUT', `You can keep up to ${MAX_CASES} cases. Delete one first.`);
    }
    const summary: CaseSummary = { id: record.id, kind: record.kind, title: record.title };
    const cases = known
      ? index.cases.map((entry) => (entry.id === record.id ? summary : entry))
      : [...index.cases, summary];
    await kvs.set(this.caseKey(record.id), record);
    await kvs.set(this.indexKey(), { activeCaseId: record.id, cases } satisfies UserIndex);
    return record;
  }

  async activate(caseId: string): Promise<CaseRecord> {
    const record = await this.require(caseId);
    const index = await this.readIndex();
    await kvs.set(this.indexKey(), { ...index, activeCaseId: caseId } satisfies UserIndex);
    return record;
  }

  async remove(caseId: string): Promise<void> {
    const index = await this.readIndex();
    const cases = index.cases.filter((entry) => entry.id !== caseId);
    const activeCaseId = index.activeCaseId === caseId ? (cases[0]?.id ?? null) : index.activeCaseId;
    await kvs.set(this.indexKey(), { activeCaseId, cases } satisfies UserIndex);
    await kvs.delete(this.caseKey(caseId));
  }
}
