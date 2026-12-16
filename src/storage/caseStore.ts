import type { CaseKind, CaseRecord } from '../engine';
import { AppError } from '../errors';
import { commitDocument, readDocument } from './documents';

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
const MAX_ATTEMPTS = 8;
const EMPTY_INDEX: UserIndex = { activeCaseId: null, cases: [] };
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
  readonly accountId: string;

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
    return (await readDocument<UserIndex>(this.indexKey())).value ?? EMPTY_INDEX;
  }

  async find(caseId: string): Promise<CaseRecord | undefined> {
    if (!CASE_ID.test(caseId)) return undefined;
    return (await readDocument<CaseRecord>(this.caseKey(caseId))).value ?? undefined;
  }

  async require(caseId: string): Promise<CaseRecord> {
    const record = await this.find(caseId);
    if (!record) throw new AppError('CASE_NOT_FOUND', `No case "${caseId}" exists for your account on this site.`);
    return record;
  }

  /** Stores a new case and opens it. If the id is already in use, the stored case is opened unchanged. */
  async create(record: CaseRecord): Promise<CaseRecord> {
    const index = await this.readIndex();
    if (index.cases.length >= MAX_CASES && !index.cases.some((entry) => entry.id === record.id)) {
      throw new AppError('INVALID_INPUT', `You can keep up to ${MAX_CASES} cases. Delete one first.`);
    }
    const { version, value } = await readDocument<CaseRecord>(this.caseKey(record.id));
    const created = value ? null : await this.replace(record, version);
    const stored = value ?? created ?? (await this.require(record.id));
    await this.open(stored);
    return stored;
  }

  /**
   * Saves `record` in place of the version that was read. Returns null when another tab or
   * invocation saved first; the caller then has to start again from the stored case.
   */
  async replace(record: CaseRecord, readVersion: number): Promise<CaseRecord | null> {
    const next: CaseRecord = { ...record, version: readVersion + 1 };
    if (Buffer.byteLength(JSON.stringify(next), 'utf8') > MAX_CASE_BYTES) {
      throw new AppError('CASE_TOO_LARGE', 'This case is full. Start a new case for further tests.');
    }
    return (await commitDocument(this.caseKey(next.id), readVersion, next)) ? next : null;
  }

  async activate(caseId: string): Promise<CaseRecord> {
    const record = await this.find(caseId);
    if (!record) {
      await this.unlist(caseId);
      return this.require(caseId);
    }
    await this.open(record);
    return record;
  }

  /** Deletes the version that was read. Returns false if the case changed since. */
  async remove(record: CaseRecord): Promise<boolean> {
    if (!(await commitDocument(this.caseKey(record.id), record.version, null, { erasePast: true }))) return false;
    await this.unlist(record.id);
    return true;
  }

  /** Lists the case once and makes it the active case. */
  async open({ id, kind, title }: CaseRecord): Promise<void> {
    await this.updateIndex(({ cases }) => {
      const summary: CaseSummary = { id, kind, title };
      const known = cases.some((entry) => entry.id === id);
      return {
        activeCaseId: id,
        cases: known ? cases.map((entry) => (entry.id === id ? summary : entry)) : [...cases, summary],
      };
    });
  }

  private async unlist(caseId: string): Promise<void> {
    await this.updateIndex((index) => {
      const cases = index.cases.filter((entry) => entry.id !== caseId);
      return { cases, activeCaseId: index.activeCaseId === caseId ? (cases[0]?.id ?? null) : index.activeCaseId };
    }, true);
  }

  private async updateIndex(change: (index: UserIndex) => UserIndex, erasePast = false): Promise<void> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const { version, value } = await readDocument<UserIndex>(this.indexKey());
      const next = change(value ?? EMPTY_INDEX);
      if (JSON.stringify(next) === JSON.stringify(value)) return;
      if (await commitDocument(this.indexKey(), version, next, { erasePast })) return;
    }
    throw new AppError('CASE_CHANGED', 'Another tab is saving at the same time. Try again.');
  }
}
