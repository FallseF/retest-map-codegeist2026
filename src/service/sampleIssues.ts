import { randomUUID } from 'node:crypto';
import { DEMO_CASE_ID } from '../demo/scenario';
import {
  markerOf,
  MAX_SAMPLE_ISSUES,
  planSampleIssues,
  type CaseRecord,
  type CreatedIssue,
  type NumberedTarget,
  type SampleOperation,
  type SampleTarget,
} from '../engine';
import { AppError } from '../errors';
import * as jira from '../jira/client';
import type { CaseStore } from '../storage/caseStore';
import { update } from './cases';

export interface SampleIssueOutcome {
  record: CaseRecord;
  message: string;
  /** True when something is left for the user to do or to know about. */
  needsAttention: boolean;
}

/** What the page showed when the user decided. `targets` lists what the step acts on: test ids or work item keys. */
export interface Shown {
  version: unknown;
  targets: unknown;
}

/** Time for a running attempt to end, so that nobody gives up on it while it still creates. */
const SETTLE_MS = 2 * 60_000;

/** In plan order. Null stands for the change itself. */
const testIdsOf = (targets: readonly SampleTarget[]): Array<string | null> => targets.map((target) => target.testId);
const plural = (count: number): string => `${count} work item${count === 1 ? '' : 's'}`;
const sentences = (...parts: Array<string | false | null>): string => parts.filter(Boolean).join(' ');
const UNFINISHED = 'An earlier attempt to create sample work items has not finished. Choose "Check what was created" under Jira work items.';

/** A tab that shows an older state must not create or delete anything the user did not see there. */
function requireAsShown(record: CaseRecord, shown: Shown, targets: ReadonlyArray<string | null>): void {
  if (shown.version === record.version && JSON.stringify(shown.targets) === JSON.stringify(targets)) return;
  throw new AppError(
    'CASE_CHANGED',
    'This case was updated in another tab, so nothing was created or deleted. Reload the page, check the list and try again.',
  );
}

/**
 * Creates the planned work items in a project the user picked. The plan is saved first:
 * of two simultaneous attempts only one can save it, and if this one is interrupted, the
 * saved marker leads back to whatever Jira created.
 */
export async function createSampleIssues(store: CaseStore, projectId: string, shown: Shown): Promise<SampleIssueOutcome> {
  const operation: SampleOperation = {
    id: randomUUID().slice(0, 13),
    projectId,
    startedAt: new Date().toISOString(),
    targets: [],
  };
  const refused: { because: string | null } = { because: null };
  const reserved = await update(store, DEMO_CASE_ID, undefined, (draft) => {
    const planned = planSampleIssues(draft);
    requireAsShown(draft, shown, testIdsOf(planned));
    refused.because = draft.sampleOperation
      ? UNFINISHED
      : draft.createdIssues.length > 0
        ? 'The sample work items already exist. Nothing was created.'
        : planned.length === 0
          ? 'The change and every test already have a work item. Nothing was created.'
          : null;
    if (refused.because) return;
    if (planned.length > MAX_SAMPLE_ISSUES) {
      throw new AppError(
        'INVALID_INPUT',
        `This would create ${planned.length} work items, and Jira accepts ${MAX_SAMPLE_ISSUES} at once. Nothing was created. Remove tests or choose Reset Demo.`,
      );
    }
    operation.targets = planned.map((target, position) => ({ ...target, number: position + 1 }));
    draft.sampleOperation = operation;
  });
  if (refused.because) return { record: reserved, message: refused.because, needsAttention: true };

  let result: jira.SampleIssues;
  try {
    result = await jira.createSampleIssues(projectId, markerOf(operation), operation.targets);
  } catch (error) {
    if (error instanceof AppError && error.code === 'JIRA_OUTCOME_UNKNOWN') {
      throw new AppError(error.code, `${error.message} Choose "Check what was created" under Jira work items before you try again.`);
    }
    // Jira refused the request, so nothing exists and the plan can be dropped.
    await update(store, DEMO_CASE_ID, undefined, (draft) => {
      if (draft.sampleOperation?.id === operation.id) delete draft.sampleOperation;
    });
    throw error;
  }
  const { record, created, linksSkippedReason } = await register(store, operation, result, []);
  const missing = operation.targets.length - created;
  return {
    record,
    needsAttention: missing > 0 || linksSkippedReason !== null,
    message: sentences(
      `Created ${plural(created)}.`,
      missing > 0 && `${missing} of ${operation.targets.length} are missing.`,
      result.problem,
      linksSkippedReason && `Not all Jira links were added: ${linksSkippedReason}`,
    ),
  };
}

/**
 * Picks up an interrupted attempt and registers what Jira shows of it. A work item that is
 * not found may still exist: the search can lag, however long ago the attempt was. So the
 * attempt stays open for the missing ones until they are found or the user gives up on them.
 */
export async function reconcileSampleIssues(store: CaseStore): Promise<SampleIssueOutcome> {
  const current = await store.require(DEMO_CASE_ID);
  const operation = current.sampleOperation;
  if (!operation) return { record: current, message: 'There is no unfinished attempt.', needsAttention: false };
  const result = await jira.findSampleIssues({
    projectId: operation.projectId,
    marker: markerOf(operation),
    targets: operation.targets,
    startedAt: operation.startedAt,
    accountId: store.accountId,
  });
  const missing = operation.targets.filter((_, position) => !result.issues[position]);
  const { record, created, linksSkippedReason } = await register(store, operation, result, missing);
  return {
    record,
    needsAttention: missing.length > 0 || linksSkippedReason !== null,
    message: sentences(
      `Found ${plural(created)}.`,
      missing.length > 0 && `${missing.length} not confirmed yet. Jira's search can lag behind, so check again in two minutes.`,
      result.problem,
      linksSkippedReason && `Not all Jira links were added: ${linksSkippedReason}`,
    ),
  };
}

/** Ends an attempt whose remaining work items the user looked for in Jira and did not find. */
export async function dismissSampleOperation(store: CaseStore, shown: Shown): Promise<SampleIssueOutcome> {
  let dismissed = 0;
  const record = await update(store, DEMO_CASE_ID, undefined, (draft) => {
    const operation = draft.sampleOperation;
    requireAsShown(draft, shown, testIdsOf(operation?.targets ?? []));
    if (!operation) throw new AppError('INVALID_INPUT', 'There is no unfinished attempt.');
    if (Date.now() - Date.parse(operation.startedAt) < SETTLE_MS) {
      throw new AppError('INVALID_INPUT', 'Jira may still be creating them. Wait two minutes, then check again before you stop looking.');
    }
    dismissed = operation.targets.length;
    delete draft.sampleOperation;
  });
  return { record, message: `Stopped looking for ${plural(dismissed)}. Nothing was changed in Jira.`, needsAttention: false };
}

/**
 * Puts the work items on the cleanup list and links them to tests that have none. The
 * attempt stays open for the `unconfirmed` targets and ends when there are none.
 */
async function register(
  store: CaseStore,
  operation: SampleOperation,
  { issues }: jira.SampleIssues,
  unconfirmed: readonly NumberedTarget[],
): Promise<{ record: CaseRecord; created: number; linksSkippedReason: string | null }> {
  const created = issues.filter((issue) => issue !== null);
  const stillOpen = new Set(unconfirmed.map((target) => target.number));
  const record = await update(store, DEMO_CASE_ID, undefined, (draft) => {
    const tracked = new Set(draft.createdIssues.map((issue) => issue.id));
    draft.createdIssues.push(...created.filter((issue) => !tracked.has(issue.id)));
    // Another invocation may have ended this attempt already. Nothing goes untracked either way.
    const open = draft.sampleOperation;
    if (open?.id !== operation.id) return;
    open.targets = open.targets.filter((target) => stillOpen.has(target.number));
    if (open.targets.length === 0) delete draft.sampleOperation;
    operation.targets.forEach(({ testId }, position) => {
      const issue = issues[position];
      if (!issue) return;
      if (testId === null) {
        draft.changeIssue ??= issue;
        return;
      }
      const test = draft.tests.find((candidate) => candidate.id === testId);
      if (test) test.issue ??= issue;
    });
  });
  return {
    record,
    created: created.length,
    linksSkippedReason: await linkToChange(record, new Set(created.map((issue) => issue.id))),
  };
}

/**
 * Adds the Jira links that the `added` work items make possible. Links are only added between
 * work items this app created, never to one the user linked.
 */
async function linkToChange(record: CaseRecord, added: ReadonlySet<string>): Promise<string | null> {
  const own = new Set(record.createdIssues.map((issue) => issue.id));
  const change = record.changeIssue;
  const tests = record.tests.flatMap(({ issue }) => (issue && own.has(issue.id) ? [issue] : []));
  const unlinked = change && added.has(change.id) ? tests : tests.filter((issue) => added.has(issue.id));
  if (unlinked.length === 0) return null;
  if (!change) return 'The change has no work item yet.';
  if (!own.has(change.id)) return `The change is ${change.key}, which this app did not create, so it was left as it is.`;
  try {
    return (await jira.linkTestsToChange(change, unlinked)).skippedReason;
  } catch {
    return 'Jira could not be reached.';
  }
}

function forget(draft: CaseRecord, ids: ReadonlySet<string>): void {
  draft.createdIssues = draft.createdIssues.filter((issue) => !ids.has(issue.id));
  if (draft.changeIssue && ids.has(draft.changeIssue.id)) delete draft.changeIssue;
  for (const test of draft.tests) if (test.issue && ids.has(test.issue.id)) delete test.issue;
}

const keysOf = (issues: readonly CreatedIssue[]): string => issues.map((issue) => issue.key).join(', ');

/**
 * Deletes the work items the user was shown, all of which this app created. A 404 is not
 * proof of deletion, so such a work item stays on the list until Jira confirms it or the
 * user dismisses it.
 */
export async function deleteSampleIssues(store: CaseStore, shown: Shown): Promise<SampleIssueOutcome> {
  const current = await store.require(DEMO_CASE_ID);
  const { createdIssues } = current;
  requireAsShown(current, shown, createdIssues.map((issue) => issue.key));
  const outcomes = new Map(
    await Promise.all(createdIssues.map(async (issue) => [issue.id, await jira.deleteIssue(issue.id)] as const)),
  );
  const withOutcome = (outcome: jira.DeleteOutcome): CreatedIssue[] =>
    createdIssues.filter((issue) => outcomes.get(issue.id) === outcome);
  const deleted = withOutcome('deleted');
  const record = await update(store, DEMO_CASE_ID, undefined, (draft) => {
    forget(draft, new Set(deleted.map((issue) => issue.id)));
    for (const issue of draft.createdIssues) {
      const outcome = outcomes.get(issue.id);
      if (outcome === 'notFound') issue.unverified = true;
      else if (outcome === 'refused') delete issue.unverified;
    }
  });
  const unverified = withOutcome('notFound');
  const refused = withOutcome('refused');
  const unknown = withOutcome('unknown');
  return {
    record,
    needsAttention: deleted.length < createdIssues.length,
    message: [
      `Deleted ${deleted.length}.`,
      unverified.length > 0
        ? `Unverified (404 or not visible) ${unverified.length}: ${keysOf(unverified)}. Still on the cleanup list. Try again, or dismiss what you know is gone.`
        : '',
      refused.length > 0 ? `Jira did not allow deleting ${keysOf(refused)}; ask a project admin.` : '',
      unknown.length > 0 ? `Jira gave no clear answer for ${keysOf(unknown)}; try again.` : '',
    ].filter(Boolean).join(' '),
  };
}

/** Ends tracking of the unverified work items the user was shown and confirmed. */
export async function dismissUnverifiedIssues(
  store: CaseStore,
  version: number | undefined,
  issueIds: readonly string[],
): Promise<SampleIssueOutcome> {
  const confirmed = new Set(issueIds);
  let dismissed: CreatedIssue[] = [];
  const record = await update(store, DEMO_CASE_ID, version, (draft) => {
    dismissed = draft.createdIssues.filter((issue) => issue.unverified && confirmed.has(issue.id));
    if (dismissed.length === 0) throw new AppError('INVALID_INPUT', 'None of these work items is waiting for a confirmation.');
    forget(draft, new Set(dismissed.map((issue) => issue.id)));
  });
  return { record, message: `Stopped tracking ${keysOf(dismissed)}. Nothing was changed in Jira.`, needsAttention: false };
}
