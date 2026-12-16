import api from '@forge/api';
import type { IssueLink } from '../engine';
import { readIssues, readLinkedIssues, type RelatedIssue } from './client';

export interface RelatedIssues {
  source: 'Teamwork Graph' | 'Jira REST fallback';
  note: string;
  issues: RelatedIssue[];
}

const OPERATION = 'retestmap_workItemHierarchy';

// `summary`, not `title`: the live schema rejects `title` on JiraWorkItem.
const QUERY = `query ${OPERATION}($id: ID!) {
  jiraWorkItemHierarchy(id: $id, kinds: [CHILD, BLOCKED_BY], first: 25) {
    edges { node { ... on JiraWorkItem { id summary } } }
    pageInfo { hasNextPage }
  }
}`;

interface GraphAnswer {
  ids: string[];
  hasMore: boolean;
}

async function queryGraph(cloudId: string, issueId: string): Promise<GraphAnswer> {
  const response = await api
    .asUser()
    .requestTeamworkGraph(QUERY, { id: `ari:cloud:jira:${cloudId}:issue/${issueId}` }, OPERATION);
  if (!response.ok) throw new Error(`status ${response.status}`);
  const body = (await response.json()) as {
    errors?: Array<{ message?: string }>;
    data?: {
      jiraWorkItemHierarchy?: {
        edges?: Array<{ node?: { id?: string } | null }>;
        pageInfo?: { hasNextPage?: boolean };
      } | null;
    };
  };
  if (body.errors?.length) throw new Error(body.errors[0]?.message ?? 'query rejected');
  const hierarchy = body.data?.jiraWorkItemHierarchy;
  const ids = (hierarchy?.edges ?? []).flatMap((edge) => edge.node?.id?.match(/issue\/(\d+)$/)?.[1] ?? []);
  return { ids: [...new Set(ids)], hasMore: hierarchy?.pageInfo?.hasNextPage ?? false };
}

async function askGraph(cloudId: string, issueId: string): Promise<{ answer: GraphAnswer } | { failure: string }> {
  let failure = '';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const answer = await queryGraph(cloudId, issueId);
      if (answer.ids.length > 0) return { answer };
      failure = 'it returned no work items';
    } catch (error) {
      failure = `it failed (${error instanceof Error ? error.message : 'unknown error'})`;
    }
  }
  return { failure };
}

/**
 * Suggests work items around the change so that a missing test can be spotted. Teamwork
 * Graph answers a missing permission with an empty list, so an empty answer is never
 * reported as "nothing is related"; the Jira links are read instead.
 */
export async function findRelatedIssues(issue: IssueLink, cloudId: string | undefined): Promise<RelatedIssues> {
  const outcome = cloudId
    ? await askGraph(cloudId, issue.id)
    : { failure: 'the site id was not available' };
  let reason = 'failure' in outcome ? outcome.failure : 'its work items are not readable';
  if ('answer' in outcome) {
    try {
      const { found } = await readIssues(outcome.answer.ids);
      if (found.length > 0) {
        return {
          source: 'Teamwork Graph',
          note: outcome.answer.hasMore ? 'Showing the first 25 child and blocking work items.' : 'Child and blocking work items.',
          issues: found.map((item) => ({ ...item, relation: 'child or blocker' })),
        };
      }
    } catch (error) {
      reason = `the details of its work items could not be read (${error instanceof Error ? error.message : 'unknown error'})`;
    }
  }
  return {
    source: 'Jira REST fallback',
    note: `Teamwork Graph was not used because ${reason}. New work items can take several minutes to appear in it.`,
    issues: await readLinkedIssues(issue.id),
  };
}
