import type { CaseRecord } from '../engine';
import { readIssues, type IssueDetails } from '../jira/client';

export interface JiraFacts {
  /** Live details for linked work items. Never stored, so revoked access takes effect at once. */
  issues: IssueDetails[];
  unreadableIssueIds: string[];
  warning: string | null;
}

/** Reads every work item linked to the case with the caller's own Jira permissions. */
export async function readJiraFacts(caseRecord: CaseRecord): Promise<JiraFacts> {
  const ids = [caseRecord.changeIssue, ...caseRecord.tests.map((test) => test.issue)].flatMap((issue) =>
    issue ? [issue.id] : [],
  );
  if (ids.length === 0) return { issues: [], unreadableIssueIds: [], warning: null };
  try {
    const { found, unreadableIds } = await readIssues([...new Set(ids)]);
    return { issues: found, unreadableIssueIds: unreadableIds, warning: null };
  } catch {
    return {
      issues: [],
      unreadableIssueIds: [],
      warning: 'Jira could not be reached, so linked work items were not re-checked.',
    };
  }
}
