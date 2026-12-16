import { buildSummaryComment, evaluateRetest, resolveRevision } from '../engine';
import { AppError } from '../errors';
import { addComment } from '../jira/client';
import type { CaseStore } from '../storage/caseStore';
import { readJiraFacts } from './jiraFacts';

/** What the page showed when the user chose to post. */
export interface ShownSummary {
  version: unknown;
  changeIssueKey: unknown;
  componentId: string;
  targetRevision: string;
  /** The full preview. */
  text: unknown;
}

export interface PostedComment {
  commentId: string;
  issueKey: string;
}

/**
 * Posts the retest summary to the work item of the change. The comment is built here from
 * stored data, never taken from the page. It is posted only if it is word for word what the
 * user has just read there.
 */
export async function postSummaryComment(store: CaseStore, caseId: string, shown: ShownSummary): Promise<PostedComment> {
  const record = await store.require(caseId);
  if (shown.version !== record.version) {
    throw new AppError('CASE_CHANGED', 'This case was updated in another tab, so nothing was posted. Check the new preview and try again.');
  }
  const issue = record.changeIssue;
  if (!issue) throw new AppError('INVALID_INPUT', 'Link the change to a Jira work item first. Nothing was posted.');
  if (shown.changeIssueKey !== issue.key) {
    throw new AppError('CASE_CHANGED', `The change is linked to ${issue.key} now, so nothing was posted. Check the new preview and try again.`);
  }
  const component = record.components.find((candidate) => candidate.id === shown.componentId);
  if (!component) throw new AppError('INVALID_INPUT', 'The changed component is no longer in this case. Nothing was posted.');
  const target = resolveRevision(component, shown.targetRevision);
  if (target.status !== 'ok' || target.revision === component.currentRevision) {
    throw new AppError('INVALID_INPUT', `Select a target revision other than ${component.currentRevision} first. Nothing was posted.`);
  }
  const change = { componentId: component.id, targetRevision: target.revision };
  const comment = buildSummaryComment(record, evaluateRetest(record, change, await readJiraFacts(record)));
  if (shown.text !== comment.text) {
    throw new AppError('CASE_CHANGED', 'The result is different from the preview now, so nothing was posted. Check the new preview and try again.');
  }
  return { commentId: await addComment(issue, comment.document), issueKey: issue.key };
}
