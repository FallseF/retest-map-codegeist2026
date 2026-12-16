import type { CaseRecord } from '../engine';
import { AppError } from '../errors';
import { readIssues, type IssueDetails } from '../jira/client';

/**
 * `unreadable`: Jira answered, but left out some work items (deleted or hidden from this user).
 * `notAuthorized` and `unavailable`: the check itself failed, so nothing is known about any of them.
 */
export type JiraCheckStatus = 'notLinked' | 'ok' | 'unreadable' | 'notAuthorized' | 'unavailable';

export interface JiraFacts {
  status: JiraCheckStatus;
  /** Live details for linked work items. Never stored, so revoked access takes effect at once. */
  issues: IssueDetails[];
  unreadableIssueIds: string[];
  uncheckedIssueIds: string[];
  warning: string | null;
}

const KEYS_SHOWN = 5;

/** Reads every work item linked to the case with the caller's own Jira permissions. */
export async function readJiraFacts(caseRecord: CaseRecord): Promise<JiraFacts> {
  const linked = new Map(
    [caseRecord.changeIssue, ...caseRecord.tests.map((test) => test.issue)].flatMap((issue) =>
      issue ? [[issue.id, issue.key] as const] : [],
    ),
  );
  const ids = [...linked.keys()];
  if (ids.length === 0) {
    return { status: 'notLinked', issues: [], unreadableIssueIds: [], uncheckedIssueIds: [], warning: null };
  }
  try {
    const { found, unreadableIds } = await readIssues(ids);
    const keys = unreadableIds.map((id) => linked.get(id));
    const more = keys.length > KEYS_SHOWN ? ` and ${keys.length - KEYS_SHOWN} more` : '';
    return {
      status: unreadableIds.length > 0 ? 'unreadable' : 'ok',
      issues: found,
      unreadableIssueIds: unreadableIds,
      uncheckedIssueIds: [],
      warning:
        unreadableIds.length > 0
          ? `Jira did not return ${keys.slice(0, KEYS_SHOWN).join(', ')}${more}. Each was deleted or is hidden from you. Tests linked to them are Unknown.`
          : null,
    };
  } catch (error) {
    const notAuthorized = error instanceof AppError && error.code === 'JIRA_NOT_AUTHORIZED';
    return {
      status: notAuthorized ? 'notAuthorized' : 'unavailable',
      issues: [],
      unreadableIssueIds: [],
      uncheckedIssueIds: ids,
      warning: notAuthorized
        ? 'Jira did not accept your authorization, so linked work items were not checked. Tests linked to them are Unknown until they are.'
        : 'Jira could not be reached, so linked work items were not checked. Tests linked to them are Unknown until they are.',
    };
  }
}
