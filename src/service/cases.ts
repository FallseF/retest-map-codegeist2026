import { randomUUID } from 'node:crypto';
import { buildDemoCase, DEMO_CASE_ID } from '../demo/scenario';
import {
  indexComponents,
  resolveDependencyClosure,
  takeSnapshot,
  type CaseRecord,
  type ComponentNode,
  type EvidenceResult,
  type IssueLink,
  type TestRecord,
} from '../engine';
import { AppError } from '../errors';
import { createIssues, deleteIssue, linkTestsToChange, readIssue } from '../jira/client';
import type { CaseStore } from '../storage/caseStore';

const LIMITS = { components: 40, tests: 100 } as const;

const now = (): string => new Date().toISOString();

/** Applies `change` to a fresh copy and saves it, refusing to overwrite a newer version. */
async function update(
  store: CaseStore,
  caseId: string,
  expectedVersion: number | undefined,
  change: (draft: CaseRecord) => void,
): Promise<CaseRecord> {
  const current = await store.require(caseId);
  if (expectedVersion !== undefined && expectedVersion !== current.version) {
    throw new AppError('CASE_CHANGED', 'This case was changed in another tab. The latest version is shown now; repeat your edit.');
  }
  const draft = structuredClone(current);
  change(draft);
  return store.save({ ...draft, version: current.version + 1, updatedAt: now() });
}

function slugFor(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'item';
  let slug = base;
  for (let suffix = 2; taken.includes(slug); suffix += 1) slug = `${base}-${suffix}`;
  return slug;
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
  const existing = await store.find(DEMO_CASE_ID);
  return store.save(existing ?? buildDemoCase(now()));
}

/** Restores the four original results. Work items created for the demo stay linked. */
export async function resetDemo(store: CaseStore): Promise<CaseRecord> {
  const existing = await store.find(DEMO_CASE_ID);
  const fresh = buildDemoCase(now());
  if (!existing) return store.save(fresh);
  const created = new Set(existing.createdIssues.map((issue) => issue.id));
  const keep = (issue: IssueLink | undefined): IssueLink | undefined => (issue && created.has(issue.id) ? issue : undefined);
  const changeIssue = keep(existing.changeIssue);
  return store.save({
    ...fresh,
    version: existing.version + 1,
    createdIssues: existing.createdIssues,
    ...(changeIssue ? { changeIssue } : {}),
    tests: fresh.tests.map((test) => {
      const issue = keep(existing.tests.find((candidate) => candidate.id === test.id)?.issue);
      return issue ? { ...test, issue } : test;
    }),
  });
}

export async function createCase(store: CaseStore, title: string, subject: string): Promise<CaseRecord> {
  const timestamp = now();
  return store.save({
    id: `CASE-${randomUUID().slice(0, 8).toUpperCase()}`,
    kind: 'live',
    title,
    subject,
    components: [],
    tests: [],
    evidence: [],
    createdIssues: [],
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

export async function deleteCase(store: CaseStore, caseId: string): Promise<void> {
  const record = await store.require(caseId);
  if (record.createdIssues.length > 0) {
    throw new AppError('CLEANUP_REQUIRED', 'Delete the sample Jira work items first, so none are left behind.');
  }
  await store.remove(caseId);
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
      id: input.id ?? slugFor(input.name, draft.components.map((component) => component.id)),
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
    draft.components = draft.components.filter((component) => component.id !== componentId);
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
      snapshot: takeSnapshot(closure.componentIds, components, input),
      procedureRevision: test.procedureRevision,
      // Clock skew between invocations must not let an older result look newer.
      recordedAt: new Date(Math.max(Date.now(), newest)).toISOString(),
      sequence,
      ...(input.note ? { note: input.note } : {}),
    });
    const known = [changed.currentRevision, ...changed.candidateRevisions];
    if (!known.includes(input.targetRevision)) changed.candidateRevisions.push(input.targetRevision);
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

export interface SampleIssueOutcome {
  record: CaseRecord;
  message: string;
}

/** Creates one work item for the change and one per demo test, in a project the user picked. */
export async function createSampleIssues(store: CaseStore, projectId: string): Promise<SampleIssueOutcome> {
  const record = await store.require(DEMO_CASE_ID);
  if (record.createdIssues.length > 0) {
    return { record, message: 'The sample work items already exist. Nothing was created.' };
  }
  const { created, problem } = await createIssues(projectId, [
    { summary: `[Retest Map sample] ${record.title}`, description: 'Synthetic engineering change created by Retest Map. Delete it from the Retest Map page.' },
    ...record.tests.map((test) => ({
      summary: `[Retest Map sample] ${test.name}`,
      description: 'Synthetic test record created by Retest Map. Delete it from the Retest Map page.',
    })),
  ]);
  const [changeIssue, ...testIssues] = created;
  const saved = await update(store, record.id, undefined, (draft) => {
    draft.createdIssues = created.filter((issue): issue is IssueLink => issue !== null);
    if (changeIssue) draft.changeIssue = changeIssue;
    record.tests.forEach((test, position) => {
      const issue = testIssues[position];
      const target = draft.tests.find((candidate) => candidate.id === test.id);
      if (issue && target) target.issue = issue;
    });
  });
  const linked =
    changeIssue !== null &&
    changeIssue !== undefined &&
    (await linkTestsToChange(changeIssue, testIssues.filter((issue): issue is IssueLink => issue !== null)).catch(() => false));
  return {
    record: saved,
    message: [
      `Created ${saved.createdIssues.length} work items.`,
      problem ? `Jira rejected some: ${problem}` : '',
      linked ? '' : 'They could not be linked to each other on this site.',
    ].filter(Boolean).join(' '),
  };
}

/** Deletes only work items this app created for the caller's demo, and keeps any Jira refuses to delete. */
export async function deleteSampleIssues(store: CaseStore): Promise<SampleIssueOutcome> {
  const record = await store.require(DEMO_CASE_ID);
  const outcomes = await Promise.all(
    record.createdIssues.map(async (issue) => ({ issue, deleted: await deleteIssue(issue.id).catch(() => false) })),
  );
  const deletedIds = new Set(outcomes.filter((outcome) => outcome.deleted).map((outcome) => outcome.issue.id));
  const saved = await update(store, record.id, undefined, (draft) => {
    draft.createdIssues = draft.createdIssues.filter((issue) => !deletedIds.has(issue.id));
    if (draft.changeIssue && deletedIds.has(draft.changeIssue.id)) delete draft.changeIssue;
    for (const test of draft.tests) if (test.issue && deletedIds.has(test.issue.id)) delete test.issue;
  });
  const left = saved.createdIssues.map((issue) => issue.key);
  return {
    record: saved,
    message:
      left.length === 0
        ? `Deleted ${deletedIds.size} work items.`
        : `Deleted ${deletedIds.size} work items. Jira did not allow deleting ${left.join(', ')}; ask a project admin.`,
  };
}
