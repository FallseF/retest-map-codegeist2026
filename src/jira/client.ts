import api, { route, type Route } from '@forge/api';
import type { IssueLink } from '../engine';
import { AppError } from '../errors';

export interface IssueDetails extends IssueLink {
  summary: string;
  status: string;
  statusCategory: string;
}

export interface RelatedIssue extends IssueDetails {
  relation: string;
}

export interface ProjectOption {
  id: string;
  key: string;
  name: string;
}

interface JiraIssue {
  id: string;
  key: string;
  fields?: {
    summary?: string;
    status?: { name?: string; statusCategory?: { key?: string } };
    parent?: JiraIssue;
    subtasks?: JiraIssue[];
    issuelinks?: Array<{
      type?: { inward?: string; outward?: string };
      inwardIssue?: JiraIssue;
      outwardIssue?: JiraIssue;
    }>;
  };
}

const toDetails = (issue: JiraIssue): IssueDetails => ({
  id: issue.id,
  key: issue.key,
  summary: issue.fields?.summary ?? '',
  status: issue.fields?.status?.name ?? 'Unknown status',
  statusCategory: issue.fields?.status?.statusCategory?.key ?? 'undefined',
});

async function request(path: Route, init?: { method: string; body?: unknown }): Promise<{ status: number; body: unknown }> {
  const response = await api
    .asUser()
    .requestJira(path, {
      method: init?.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(init?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
    .catch((error: unknown) => {
      console.error('Jira request failed', error);
      throw new AppError('JIRA_UNAVAILABLE', 'Jira could not be reached with your account. Reload the page and try again.');
    });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

const succeeded = (status: number): boolean => status >= 200 && status < 300;

function describeJiraError(body: unknown, status: number): string {
  const { errorMessages, errors } = (body ?? {}) as { errorMessages?: string[]; errors?: Record<string, string> };
  const detail = [...(errorMessages ?? []), ...Object.values(errors ?? {})].filter(Boolean).join(' ');
  return detail || `Jira answered with status ${status}.`;
}

export async function readIssue(key: string): Promise<IssueDetails> {
  const { status, body } = await request(route`/rest/api/3/issue/${key}?fields=summary,status`);
  if (status === 404 || status === 403 || status === 401) {
    throw new AppError('ISSUE_NOT_READABLE', `${key} does not exist or you do not have permission to view it.`);
  }
  if (!succeeded(status)) throw new AppError('JIRA_UNAVAILABLE', describeJiraError(body, status));
  return toDetails(body as JiraIssue);
}

/**
 * Reads up to 100 work items as the current user. Ids Jira does not return were deleted
 * or are hidden from this user.
 */
export async function readIssues(ids: readonly string[]): Promise<{ found: IssueDetails[]; unreadableIds: string[] }> {
  const found: IssueDetails[] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const { status, body } = await request(route`/rest/api/3/issue/bulkfetch`, {
      method: 'POST',
      body: { issueIdsOrKeys: ids.slice(start, start + 100), fields: ['summary', 'status'] },
    });
    if (!succeeded(status)) throw new AppError('JIRA_UNAVAILABLE', describeJiraError(body, status));
    found.push(...((body as { issues?: JiraIssue[] }).issues ?? []).map(toDetails));
  }
  const foundIds = new Set(found.map((issue) => issue.id));
  return { found, unreadableIds: ids.filter((id) => !foundIds.has(id)) };
}

export async function listCreatableProjects(): Promise<ProjectOption[]> {
  const { status, body } = await request(
    route`/rest/api/3/project/search?action=create&orderBy=name&maxResults=50`,
  );
  if (!succeeded(status)) throw new AppError('JIRA_UNAVAILABLE', describeJiraError(body, status));
  return ((body as { values?: ProjectOption[] }).values ?? []).map(({ id, key, name }) => ({ id, key, name }));
}

interface IssueTypeMeta {
  id: string;
  name: string;
  subtask?: boolean;
  hierarchyLevel?: number;
}

interface FieldMeta {
  fieldId?: string;
  key?: string;
  required?: boolean;
  hasDefaultValue?: boolean;
}

const FIELDS_WE_SEND = new Set(['project', 'issuetype', 'summary', 'reporter']);

/** Finds a standard work type in the project that can be created with a summary alone. */
async function findSimpleIssueType(projectId: string): Promise<{ id: string; acceptsDescription: boolean }> {
  const types = await request(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes?maxResults=50`);
  if (!succeeded(types.status)) throw new AppError('JIRA_UNAVAILABLE', describeJiraError(types.body, types.status));
  const listed = (types.body as { issueTypes?: IssueTypeMeta[]; values?: IssueTypeMeta[] }) ?? {};
  const candidates = (listed.issueTypes ?? listed.values ?? []).filter(
    (type) => !type.subtask && (type.hierarchyLevel ?? 0) === 0,
  );
  candidates.sort((a, b) => Number(b.name === 'Task') - Number(a.name === 'Task'));

  for (const candidate of candidates.slice(0, 5)) {
    const meta = await request(
      route`/rest/api/3/issue/createmeta/${projectId}/issuetypes/${candidate.id}?maxResults=200`,
    );
    if (!succeeded(meta.status)) continue;
    const listedFields = (meta.body as { fields?: FieldMeta[]; values?: FieldMeta[] }) ?? {};
    const fields = (listedFields.fields ?? listedFields.values ?? []).map((field) => ({
      ...field,
      name: field.fieldId ?? field.key ?? '',
    }));
    const blocked = fields.some((field) => field.required && !field.hasDefaultValue && !FIELDS_WE_SEND.has(field.name));
    if (!blocked) return { id: candidate.id, acceptsDescription: fields.some((field) => field.name === 'description') };
  }
  throw new AppError(
    'INVALID_INPUT',
    'No work type in this project can be created with only a summary. Choose another project.',
  );
}

const toDocument = (text: string): unknown => ({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

export interface NewIssue {
  summary: string;
  description: string;
}

/** Creates the work items in one request. `created[i]` is null when Jira rejected `items[i]`. */
export async function createIssues(
  projectId: string,
  items: readonly NewIssue[],
): Promise<{ created: Array<IssueLink | null>; problem: string | null }> {
  const type = await findSimpleIssueType(projectId);
  const { status, body } = await request(route`/rest/api/3/issue/bulk`, {
    method: 'POST',
    body: {
      issueUpdates: items.map(({ summary, description }) => ({
        fields: {
          project: { id: projectId },
          issuetype: { id: type.id },
          summary,
          ...(type.acceptsDescription ? { description: toDocument(description) } : {}),
        },
      })),
    },
  });
  const result = (body ?? {}) as {
    issues?: JiraIssue[];
    errors?: Array<{ failedElementNumber?: number; elementErrors?: unknown }>;
  };
  const issues = result.issues ?? [];
  if (!succeeded(status) || issues.length === 0) {
    throw new AppError('JIRA_UNAVAILABLE', describeJiraError(result.errors?.[0]?.elementErrors ?? body, status));
  }
  const rejected = new Set((result.errors ?? []).map((error) => error.failedElementNumber));
  const queue = issues.map(({ id, key }) => ({ id, key }));
  return {
    created: items.map((_, position) => (rejected.has(position) ? null : (queue.shift() ?? null))),
    problem: rejected.size > 0 ? describeJiraError(result.errors?.[0]?.elementErrors, status) : null,
  };
}

/** Links each test so that it blocks the change. Returns false when the site has no usable link type. */
export async function linkTestsToChange(change: IssueLink, tests: readonly IssueLink[]): Promise<boolean> {
  const types = await request(route`/rest/api/3/issueLinkType`);
  if (!succeeded(types.status)) return false;
  const available = (types.body as { issueLinkTypes?: Array<{ id: string; name: string }> }).issueLinkTypes ?? [];
  const type = available.find((candidate) => candidate.name === 'Blocks') ?? available[0];
  if (!type) return false;
  const results = await Promise.all(
    tests.map((test) =>
      request(route`/rest/api/3/issueLink`, {
        method: 'POST',
        body: { type: { id: type.id }, inwardIssue: { id: test.id }, outwardIssue: { id: change.id } },
      }),
    ),
  );
  return results.every((result) => succeeded(result.status));
}

/** Deletes one work item. A work item that is already gone counts as deleted. */
export async function deleteIssue(id: string): Promise<boolean> {
  const { status } = await request(route`/rest/api/3/issue/${id}`, { method: 'DELETE' });
  return succeeded(status) || status === 404;
}

export async function readLinkedIssues(id: string): Promise<RelatedIssue[]> {
  const { status, body } = await request(route`/rest/api/3/issue/${id}?fields=issuelinks,subtasks,parent`);
  if (!succeeded(status)) throw new AppError('JIRA_UNAVAILABLE', describeJiraError(body, status));
  const { issuelinks = [], subtasks = [], parent } = (body as JiraIssue).fields ?? {};
  return [
    ...issuelinks.flatMap(({ type, inwardIssue, outwardIssue }) => [
      ...(inwardIssue ? [{ ...toDetails(inwardIssue), relation: type?.inward ?? 'linked' }] : []),
      ...(outwardIssue ? [{ ...toDetails(outwardIssue), relation: type?.outward ?? 'linked' }] : []),
    ]),
    ...subtasks.map((issue) => ({ ...toDetails(issue), relation: 'child' })),
    ...(parent ? [{ ...toDetails(parent), relation: 'parent' }] : []),
  ];
}
