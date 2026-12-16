import { randomUUID } from 'node:crypto';
import { buildDemoCase, DEMO_CASE_ID } from '../demo/scenario';
import {
  indexComponents,
  resolveDependencyClosure,
  resolveRevision,
  takeSnapshot,
  type CaseRecord,
  type ComponentNode,
  type EvidenceResult,
  type TestRecord,
} from '../engine';
import { AppError } from '../errors';
import { readIssue } from '../jira/client';
import type { CaseStore } from '../storage/caseStore';

const LIMITS = { components: 40, tests: 100 } as const;
const MAX_ATTEMPTS = 8;

const now = (): string => new Date().toISOString();

/**
 * Applies `change` to the newest stored case and saves it. With `expectedVersion`, an edit
 * made from an older view is refused. Without it, the edit is repeated on the newer case.
 * `change` may run more than once, so it must not have side effects.
 */
export async function update(
  store: CaseStore,
  caseId: string,
  expectedVersion: number | undefined,
  change: (draft: CaseRecord) => CaseRecord | void,
): Promise<CaseRecord> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const current = await store.require(caseId);
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      throw new AppError('CASE_CHANGED', 'This case was changed in another tab. The latest version is shown now; repeat your edit.');
    }
    const draft = structuredClone(current);
    const next = change(draft) ?? draft;
    if (JSON.stringify(next) === JSON.stringify(current)) return current;
    const saved = await store.replace({ ...next, updatedAt: now() }, current.version);
    if (saved) {
      await store.open(saved);
      return saved;
    }
  }
  throw new AppError('CASE_CHANGED', 'Another tab is saving at the same time. Try again.');
}

function slugFor(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'item';
  let slug = base;
  for (let suffix = 2; taken.includes(slug); suffix += 1) slug = `${base}-${suffix}`;
  return slug;
}

/**
 * Every component id this case has ever used. Old results and unresolved references still
 * name deleted components, so giving one of these ids to a new component would hand it
 * results that were measured with something else.
 */
function usedComponentIds(record: CaseRecord): string[] {
  return [
    ...record.components.flatMap((component) => [component.id, ...component.dependsOn]),
    ...record.tests.flatMap((test) => test.dependsOn),
    ...record.evidence.flatMap((evidence) => evidence.snapshot.map((pair) => pair.componentId)),
    ...record.retiredComponentIds,
  ];
}

function requireTest(draft: CaseRecord, testId: string): TestRecord {
  const test = draft.tests.find((candidate) => candidate.id === testId);
  if (!test) throw new AppError('INVALID_INPUT', 'That test is no longer in this case.');
  return test;
}

function requireUniqueName(name: string, others: ReadonlyArray<{ name: string }>): void {
  if (others.some((other) => other.name.toLowerCase() === name.toLowerCase())) {
    throw new AppError('INVALID_INPUT', `"${name}" already exists in this case.`);
  }
}

export async function loadDemo(store: CaseStore): Promise<CaseRecord> {
  return store.create(buildDemoCase(now()));
}

/**
 * Restores the demo to its first state, without any linked work item. Work items created for
 * the demo stay on the cleanup list, so they can still be deleted.
 */
export async function resetDemo(store: CaseStore): Promise<CaseRecord> {
  if (!(await store.find(DEMO_CASE_ID))) return loadDemo(store);
  return update(store, DEMO_CASE_ID, undefined, ({ createdIssues, sampleOperation }) => ({
    ...buildDemoCase(now()),
    createdIssues,
    ...(sampleOperation ? { sampleOperation } : {}),
  }));
}

export async function createCase(store: CaseStore, title: string, subject: string): Promise<CaseRecord> {
  const timestamp = now();
  return store.create({
    id: `CASE-${randomUUID().slice(0, 8).toUpperCase()}`,
    kind: 'live',
    title,
    subject,
    components: [],
    tests: [],
    retiredComponentIds: [],
    evidence: [],
    createdIssues: [],
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

export async function deleteCase(store: CaseStore, caseId: string): Promise<void> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const record = await store.require(caseId);
    if (record.createdIssues.length > 0 || record.sampleOperation) {
      throw new AppError('CLEANUP_REQUIRED', 'Clean up the sample Jira work items first, so none are left behind.');
    }
    if (await store.remove(record)) return;
  }
  throw new AppError('CASE_CHANGED', 'Another tab is saving at the same time. Try again.');
}

export interface ComponentInput {
  id?: string;
  name: string;
  currentRevision: string;
  candidateRevisions: string[];
  dependsOn: string[];
}

export async function saveComponent(
  store: CaseStore,
  caseId: string,
  version: number | undefined,
  input: ComponentInput,
): Promise<CaseRecord> {
  return update(store, caseId, version, (draft) => {
    const others = draft.components.filter((component) => component.id !== input.id);
    requireUniqueName(input.name, others);
    const node: ComponentNode = {
      id: input.id ?? slugFor(input.name, usedComponentIds(draft)),
      name: input.name,
      currentRevision: input.currentRevision,
      candidateRevisions: input.candidateRevisions.filter((revision) => revision !== input.currentRevision),
      dependsOn: input.dependsOn,
    };
    if (!input.id) {
      if (draft.components.length >= LIMITS.components) {
        throw new AppError('CASE_TOO_LARGE', `A case holds up to ${LIMITS.components} components.`);
      }
      draft.components.push(node);
      return;
    }
    const position = draft.components.findIndex((component) => component.id === input.id);
    if (position < 0) throw new AppError('INVALID_INPUT', 'That component is no longer in this case.');
    draft.components[position] = node;
  });
}

/** References from other items are kept on purpose: they turn the affected tests Unknown. */
export async function deleteComponent(
  store: CaseStore,
  caseId: string,
  version: number | undefined,
  componentId: string,
): Promise<CaseRecord> {
  return update(store, caseId, version, (draft) => {
    const kept = draft.components.filter((component) => component.id !== componentId);
    if (kept.length === draft.components.length) return;
    draft.components = kept;
    draft.retiredComponentIds = [...new Set([...draft.retiredComponentIds, componentId])];
  });
}

export interface TestInput {
  id?: string;
  name: string;
  dependsOn: string[];
  procedureRevision: string;
}

export async function saveTest(
  store: CaseStore,
  caseId: string,
  version: number | undefined,
  input: TestInput,
): Promise<CaseRecord> {
  return update(store, caseId, version, (draft) => {
    requireUniqueName(input.name, draft.tests.filter((test) => test.id !== input.id));
    if (!input.id) {
      if (draft.tests.length >= LIMITS.tests) {
        throw new AppError('CASE_TOO_LARGE', `A case holds up to ${LIMITS.tests} tests.`);
      }
      draft.tests.push({
        id: slugFor(input.name, draft.tests.map((test) => test.id)),
        name: input.name,
        dependsOn: input.dependsOn,
        procedureRevision: input.procedureRevision,
        acceptedProcedureRevisions: [],
      });
      return;
    }
    const test = requireTest(draft, input.id);
    if (test.procedureRevision !== input.procedureRevision) test.acceptedProcedureRevisions = [];
    test.name = input.name;
    test.dependsOn = input.dependsOn;
    test.procedureRevision = input.procedureRevision;
  });
}

export async function deleteTest(
  store: CaseStore,
  caseId: string,
  version: number | undefined,
  testId: string,
): Promise<CaseRecord> {
  return update(store, caseId, version, (draft) => {
    draft.tests = draft.tests.filter((test) => test.id !== testId);
    draft.evidence = draft.evidence.filter((record) => record.testId !== testId);
  });
}

/** Records that a person checked the procedure change and older results still apply. */
export async function acceptProcedure(
  store: CaseStore,
  caseId: string,
  version: number | undefined,
  testId: string,
  procedureRevision: string,
): Promise<CaseRecord> {
  return update(store, caseId, version, (draft) => {
    const test = requireTest(draft, testId);
    const recorded = draft.evidence.some(
      (record) => record.testId === testId && record.procedureRevision === procedureRevision,
    );
    if (!recorded) throw new AppError('INVALID_INPUT', `No result was recorded with procedure ${procedureRevision}.`);
    test.acceptedProcedureRevisions = [...new Set([...test.acceptedProcedureRevisions, procedureRevision])];
  });
}

export interface EvidenceInput {
  testId: string;
  result: EvidenceResult;
  componentId: string;
  targetRevision: string;
  note?: string;
}

/** Stores a result against the revisions in force under the what-if change. */
export async function recordEvidence(
  store: CaseStore,
  caseId: string,
  version: number | undefined,
  input: EvidenceInput,
): Promise<CaseRecord> {
  return update(store, caseId, version, (draft) => {
    const test = requireTest(draft, input.testId);
    const components = indexComponents(draft.components);
    const changed = draft.components.find((component) => component.id === input.componentId);
    if (!changed) throw new AppError('INVALID_INPUT', 'The changed component is no longer in this case.');
    const match = resolveRevision(changed, input.targetRevision);
    if (match.status !== 'ok') {
      throw new AppError(
        'INVALID_INPUT',
        match.status === 'ambiguous'
          ? `"${input.targetRevision}" matches several revisions of ${changed.name}: ${match.candidates.join(', ')}. Choose one of them.`
          : 'Target revision is required.',
      );
    }
    const targetRevision = match.revision;
    const closure = resolveDependencyClosure(test.dependsOn, components);
    if (closure.status !== 'ok' || closure.componentIds.length === 0) {
      throw new AppError('INVALID_INPUT', 'Fix the dependencies of this test first. A result without known revisions cannot be reused later.');
    }
    const sequence = Math.max(0, ...draft.evidence.map((record) => record.sequence)) + 1;
    const newest = Math.max(0, ...draft.evidence.map((record) => Date.parse(record.recordedAt)));
    draft.evidence.push({
      id: `EV-${sequence}`,
      testId: test.id,
      result: input.result,
      snapshot: takeSnapshot(closure.componentIds, components, { componentId: changed.id, targetRevision }),
      procedureRevision: test.procedureRevision,
      // Clock skew between invocations must not let an older result look newer.
      recordedAt: new Date(Math.max(Date.now(), newest)).toISOString(),
      sequence,
      ...(input.note ? { note: input.note } : {}),
    });
    const known = [changed.currentRevision, ...changed.candidateRevisions];
    if (!known.includes(targetRevision)) changed.candidateRevisions.push(targetRevision);
  });
}

/** Links a Jira work item the caller can read. `testId` null links the change itself. */
export async function linkIssue(
  store: CaseStore,
  caseId: string,
  version: number | undefined,
  testId: string | null,
  issueKey: string,
): Promise<CaseRecord> {
  await store.require(caseId);
  const { id, key } = await readIssue(issueKey);
  return update(store, caseId, version, (draft) => {
    if (testId === null) draft.changeIssue = { id, key };
    else requireTest(draft, testId).issue = { id, key };
  });
}

export async function unlinkIssue(
  store: CaseStore,
  caseId: string,
  version: number | undefined,
  testId: string | null,
): Promise<CaseRecord> {
  return update(store, caseId, version, (draft) => {
    if (testId === null) delete draft.changeIssue;
    else delete requireTest(draft, testId).issue;
  });
}
