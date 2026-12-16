import type { IssueLink } from '../engine';
import { readLinkedIssues, type RelatedIssue } from './client';

export interface RelatedIssues {
  source: 'Jira issue links';
  issues: RelatedIssue[];
}

/** Suggests work items around the change, read as the current user, so that a missing test can be spotted. */
export async function findRelatedIssues(change: IssueLink): Promise<RelatedIssues> {
  return { source: 'Jira issue links', issues: await readLinkedIssues(change.id) };
}
