import type { CaseRecord, SampleOperation, SampleTarget } from './types';

/** Jira creates at most 50 work items in one bulk request. */
export const MAX_SAMPLE_ISSUES = 50;

/** Written on every work item of one attempt. It can be searched for in Jira. */
export const markerOf = (operation: SampleOperation): string => `retest-map-${operation.id}`;

/**
 * Lists the sample work items that would be created: one for the change and one per test.
 * Anything that already has a work item is left out, so existing links are never replaced.
 */
export function planSampleIssues(record: CaseRecord): SampleTarget[] {
  return [
    ...(record.changeIssue ? [] : [{ testId: null, name: record.title }]),
    ...record.tests.filter((test) => !test.issue).map((test) => ({ testId: test.id, name: test.name })),
  ];
}
