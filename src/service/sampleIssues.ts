import { randomUUID } from 'node:crypto';
import { DEMO_CASE_ID } from '../demo/scenario';
import { MAX_SAMPLE_ISSUES, planSampleIssues, type CaseRecord, type CreatedIssue, type SampleOperation } from '../engine';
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

/** Time for a running attempt to finish and for Jira's search to show what it created. */
const SETTLE_MS = 2 * 60_000;

const markerOf = (operation: SampleOperation): string => `retest-map-${operation.id}`;
const namesOf = (operation: SampleOperation): string[] => operation.targets.map((target) => target.name);
const plural = (count: number): string => `${count} work item${count === 1 ? '' : 's'}`;
const UNFINISHED = 'An earlier attempt to create sample work items has not finished. Choose "Check what was created" under Jira work items.';

/**
 * Creates the planned work items in a project the user picked. The plan is saved first:
 * of two simultaneous attempts only one can save it, and if this one is interrupted, the
 * saved marker leads back to whatever Jira created.
 */
export async function createSampleIssues(store: CaseStore, projectId: string): Promise<SampleIssueOutcome> {
  const operation: SampleOperation = {
    id: randomUUID().slice(0, 13),
    projectId,
    startedAt: new Date().toISOString(),
    targets: [],
  };
  const refused: { because: string | null } = { because: null };
  const reserved = await update(store, DEMO_CASE_ID, undefined, (draft) => {
    operation.targets = planSampleIssues(draft);
    refused.because = draft.sampleOperation
      ? UNFINISHED
      : draft.createdIssues.length > 0
        ? 'The sample work items already exist. Nothing was created.'
        : operation.targets.length === 0
          ? 'The change and every test already have a work item. Nothing was created.'
          : null;
    if (refused.because) return;
    if (operation.targets.length > MAX_SAMPLE_ISSUES) {
      throw new AppError(
        'INVALID_INPUT',
        `This would create ${operation.targets.length} work items, and Jira accepts ${MAX_SAMPLE_ISSUES} at once. Nothing was created. Remove tests or choose Reset Demo.`,
      );
    }
    draft.sampleOperation = operation;
  });
  if (refused.because) return { record: reserved, message: refused.because, needsAttention: true };

  let result: jira.SampleIssues;
  try {
    result = await jira.createSampleIssues(projectId, markerOf(operation), namesOf(operation));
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
  return finish(store, operation, result, 'Created');
}

/** Picks up an interrupted attempt: registers what Jira did create, or clears the way for a new one. */
export async function reconcileSampleIssues(store: CaseStore): Promise<SampleIssueOutcome> {
  const record = await store.require(DEMO_CASE_ID);
  const operation = record.sampleOperation;
  if (!operation) return { record, message: 'There is no unfinished attempt.', needsAttention: false };
  const result = await jira.findSampleIssues({
    projectId: operation.projectId,
    marker: markerOf(operation),
    names: namesOf(operation),
    startedAt: operation.startedAt,
    accountId: store.accountId,
  });
  const missing = result.issues.filter((issue) => issue === null).length;
  const settled = Date.now() - Date.parse(operation.startedAt) > SETTLE_MS;
  if (missing > 0 && !settled) {
    return {
      record,
      message: `Jira shows ${operation.targets.length - missing} of ${plural(operation.targets.length)} so far. Check again in two minutes.`,
      needsAttention: true,
    };
  }
  return finish(store, operation, result, 'Found');
}

/** Puts the work items on the cleanup list and links them to tests that have none. */
async function finish(
  store: CaseStore,
  operation: SampleOperation,
  { issues, problem }: jira.SampleIssues,
  verb: 'Created' | 'Found',
): Promise<SampleIssueOutcome> {
  const created = issues.filter((issue) => issue !== null);
  const record = await update(store, DEMO_CASE_ID, undefined, (draft) => {
    // Another invocation may have finished this attempt already. Nothing goes untracked either way.
    const isCurrent = draft.sampleOperation?.id === operation.id;
    const tracked = new Set(draft.createdIssues.map((issue) => issue.id));
    draft.createdIssues.push(...created.filter((issue) => !tracked.has(issue.id)));
    if (!isCurrent) return;
    delete draft.sampleOperation;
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
  if (created.length === 0) {
    return {
      record,
      message: 'Jira shows no work item from the unfinished attempt. You can create the sample work items again.',
      needsAttention: false,
    };
  }
  const linksSkippedReason = await linkToChange(record, operation, issues);
  return {
    record,
    needsAttention: created.length < issues.length || linksSkippedReason !== null,
    message: [
      `${verb} ${plural(created.length)}.`,
      created.length < issues.length ? `${issues.length - created.length} of ${issues.length} are missing.` : '',
      problem ? `Jira rejected some: ${problem}` : '',
      linksSkippedReason ? `Not all Jira links were added: ${linksSkippedReason}` : '',
    ].filter(Boolean).join(' '),
  };
}

/** Jira links are only added between work items this app created, never to one the user linked. */
async function linkToChange(
  record: CaseRecord,
  operation: SampleOperation,
  issues: jira.SampleIssues['issues'],
): Promise<string | null> {
  const change = issues[operation.targets.findIndex((target) => target.testId === null)];
  const tests = issues.filter((issue, position) => issue !== null && operation.targets[position]?.testId !== null);
  if (tests.length === 0) return null;
  if (!change) {
    return record.changeIssue
      ? `The change is ${record.changeIssue.key}, which this app did not create, so it was left as it is.`
      : 'The work item for the change was not created.';
  }
  try {
    return (await jira.linkTestsToChange(change, tests.filter((issue) => issue !== null))).skippedReason;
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
 * Deletes only work items this app created for the demo. A 404 is not proof of deletion, so
 * such a work item stays on the list until Jira confirms it or the user dismisses it.
 */
export async function deleteSampleIssues(store: CaseStore): Promise<SampleIssueOutcome> {
  const { createdIssues } = await store.require(DEMO_CASE_ID);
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
