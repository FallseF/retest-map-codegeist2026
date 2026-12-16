import api, { route, type Route } from '@forge/api';
import type { AdfNode, IssueLink, NumberedTarget } from '../engine';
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
    labels?: string[];
    creator?: { accountId?: string };
    created?: string;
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
      if (error instanceof Error && error.name === 'NEEDS_AUTHENTICATION_ERR') {
        throw new AppError('JIRA_NOT_AUTHORIZED', 'Retest Map is not authorized to read Jira with your account.', { cause: error });
      }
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

function failure(body: unknown, status: number): AppError {
  const code = status === 401 || status === 403 ? 'JIRA_NOT_AUTHORIZED' : 'JIRA_UNAVAILABLE';
  return new AppError(code, describeJiraError(body, status));
}

export async function readIssue(key: string): Promise<IssueDetails> {
  const { status, body } = await request(route`/rest/api/3/issue/${key}?fields=summary,status`);
  if (status === 404 || status === 403) {
    throw new AppError('ISSUE_NOT_READABLE', `${key} does not exist or you do not have permission to view it.`);
  }
  if (!succeeded(status)) throw failure(body, status);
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
    if (!succeeded(status)) throw failure(body, status);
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

interface SimpleIssueType {
  id: string;
  acceptsDescription: boolean;
  acceptsLabels: boolean;
}

const FIELDS_WE_SEND = new Set(['project', 'issuetype', 'summary', 'reporter']);

/** Finds a standard work type in the project that can be created with a summary alone. */
async function findSimpleIssueType(projectId: string): Promise<SimpleIssueType> {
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
    const accepts = (name: string): boolean => fields.some((field) => field.name === name);
    if (!blocked) {
      return { id: candidate.id, acceptsDescription: accepts('description'), acceptsLabels: accepts('labels') };
    }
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

/** The attempt's marker finds the work items again, and the target's number tells them apart. */
const labelsOf = (marker: string, target: NumberedTarget): string[] => [marker, `${marker}-${target.number}`];
const summaryWithLabel = (target: NumberedTarget): string => `[Retest Map sample] ${target.name}`;
const summaryWithMarker = (marker: string, target: NumberedTarget): string =>
  `[Retest Map sample ${marker} ${target.number}] ${target.name}`;

/** True only for a work item that carries this target's number and no other one. */
function belongsTo({ fields }: JiraIssue, marker: string, target: NumberedTarget): boolean {
  const numbered = (fields?.labels ?? []).filter((label) => label.startsWith(`${marker}-`));
  if (numbered.length === 0) return fields?.summary === summaryWithMarker(marker, target);
  const [, own] = labelsOf(marker, target);
  return numbered.length === 1 && numbered[0] === own && fields?.summary === summaryWithLabel(target);
}

/** All work items come from one request, which ends with the Forge invocation that sent it. */
const CREATION_WINDOW_MS = 2 * 60_000;
/** Forge and Jira clocks may differ a little. */
const CLOCK_TOLERANCE_MS = 60_000;

export interface SampleIssues {
  /** In the order of the targets. Null where Jira rejected or did not show a work item. */
  issues: Array<IssueLink | null>;
  problem: string | null;
}

/**
 * Creates the work items in one request and marks each with `marker`, as a label if the
 * project allows labels and in the summary otherwise, so that they can be found again.
 * Throws JIRA_OUTCOME_UNKNOWN if Jira may have created them without us seeing the answer.
 */
export async function createSampleIssues(projectId: string, marker: string, targets: readonly NumberedTarget[]): Promise<SampleIssues> {
  const type = await findSimpleIssueType(projectId);
  const { status, body } = await request(route`/rest/api/3/issue/bulk`, {
    method: 'POST',
    body: {
      issueUpdates: targets.map((target) => ({
        fields: {
          project: { id: projectId },
          issuetype: { id: type.id },
          summary: type.acceptsLabels ? summaryWithLabel(target) : summaryWithMarker(marker, target),
          ...(type.acceptsLabels ? { labels: labelsOf(marker, target) } : {}),
          ...(type.acceptsDescription
            ? { description: toDocument('Synthetic record created by Retest Map. Delete it from the Retest Map page.') }
            : {}),
        },
      })),
    },
  }).catch((error: unknown) => {
    if (error instanceof AppError && error.code === 'JIRA_NOT_AUTHORIZED') throw error;
    throw new AppError('JIRA_OUTCOME_UNKNOWN', 'Jira did not confirm whether the work items were created.');
  });
  const result = (body ?? {}) as {
    issues?: JiraIssue[];
    errors?: Array<{ failedElementNumber?: number; elementErrors?: unknown }>;
  };
  const created = result.issues ?? [];
  const rejected = new Set((result.errors ?? []).map((error) => error.failedElementNumber));
  // The answer has no numbers. Its order is only usable if every target is either created or rejected.
  const isComplete = created.length + rejected.size === targets.length;
  if (status >= 500 || status === 408 || (succeeded(status) && !isComplete)) {
    throw new AppError('JIRA_OUTCOME_UNKNOWN', 'Jira did not confirm whether the work items were created.');
  }
  if (!succeeded(status) || created.length === 0) {
    throw new AppError('JIRA_UNAVAILABLE', describeJiraError(result.errors?.[0]?.elementErrors ?? body, status));
  }
  const queue = created.map(({ id, key }) => ({ id, key }));
  return {
    issues: targets.map((_, position) => (rejected.has(position) ? null : (queue.shift() ?? null))),
    problem: rejected.size > 0 ? `Jira rejected some: ${describeJiraError(result.errors?.[0]?.elementErrors, status)}` : null,
  };
}

export interface SampleAttempt {
  projectId: string;
  marker: string;
  targets: readonly NumberedTarget[];
  startedAt: string;
  /** Who started it. The app creates work items as this user, so Jira names them as the creator. */
  accountId: string;
}

/**
 * Finds work items from an earlier attempt. Jira's search can lag behind by some seconds.
 *
 * What is found here can later be deleted, and anyone who sees the marker in Jira can copy
 * it. So the marker alone proves nothing: the creator and the creation time, which nobody
 * can edit, the target's number and the exact summary have to match as well. If two work
 * items still fit the same target, neither is taken, because a guess could delete the wrong one.
 */
export async function findSampleIssues({ projectId, marker, targets, startedAt, accountId }: SampleAttempt): Promise<SampleIssues> {
  const { status, body } = await request(route`/rest/api/3/search/jql`, {
    method: 'POST',
    body: {
      jql: `project = ${projectId} AND creator = currentUser() AND (labels = "${marker}" OR summary ~ "\\"${marker}\\"")`,
      fields: ['summary', 'labels', 'creator', 'created'],
      maxResults: 100,
    },
  });
  if (!succeeded(status)) throw failure(body, status);
  const earliest = Date.parse(startedAt) - CLOCK_TOLERANCE_MS;
  const latest = Date.parse(startedAt) + CREATION_WINDOW_MS + CLOCK_TOLERANCE_MS;
  const own = ((body as { issues?: JiraIssue[] }).issues ?? []).filter(({ fields }) => {
    const created = Date.parse(fields?.created ?? '');
    return fields?.creator?.accountId === accountId && created >= earliest && created <= latest;
  });
  const ambiguous: string[] = [];
  const issues = targets.map((target) => {
    const matches = own.filter((issue) => belongsTo(issue, marker, target));
    if (matches.length > 1) ambiguous.push(matches.map((match) => match.key).join(' and '));
    const [match] = matches;
    return match && matches.length === 1 ? { id: match.id, key: match.key } : null;
  });
  return {
    issues,
    problem:
      ambiguous.length > 0
        ? `${ambiguous.join('; ')} look the same, so this app does not track them. Delete the ones you do not need in Jira, then check again.`
        : null,
  };
}

/** Links each test so that it blocks the change. Returns why, if that was not possible. */
export async function linkTestsToChange(change: IssueLink, tests: readonly IssueLink[]): Promise<{ skippedReason: string | null }> {
  const types = await request(route`/rest/api/3/issueLinkType`);
  if (!succeeded(types.status)) return { skippedReason: 'Jira did not list its link types.' };
  const available = (types.body as { issueLinkTypes?: Array<{ id: string; name: string; outward?: string }> }).issueLinkTypes ?? [];
  const type =
    available.find(({ name }) => name.toLowerCase() === 'blocks') ??
    available.find(({ outward }) => outward?.toLowerCase() === 'blocks');
  if (!type) return { skippedReason: 'This site has no "Blocks" link type, and no other type was used instead.' };
  const results = await Promise.all(
    tests.map((test) =>
      request(route`/rest/api/3/issueLink`, {
        method: 'POST',
        body: { type: { id: type.id }, inwardIssue: { id: test.id }, outwardIssue: { id: change.id } },
      }).then(({ status }) => succeeded(status), () => false),
    ),
  );
  const failed = results.filter((linked) => !linked).length;
  return { skippedReason: failed > 0 ? `Jira rejected ${failed} of ${tests.length} links.` : null };
}

/**
 * `deleted`: Jira confirmed it. `notFound`: Jira answered 404, which means gone or hidden
 * from this user. `refused`: still there. `unknown`: no usable answer.
 */
export type DeleteOutcome = 'deleted' | 'notFound' | 'refused' | 'unknown';

export async function deleteIssue(id: string): Promise<DeleteOutcome> {
  try {
    const { status } = await request(route`/rest/api/3/issue/${id}`, { method: 'DELETE' });
    if (succeeded(status)) return 'deleted';
    if (status === 404) return 'notFound';
    return status >= 400 && status < 500 ? 'refused' : 'unknown';
  } catch (error) {
    if (error instanceof AppError) return 'unknown';
    throw error;
  }
}

/**
 * Adds a comment as the current user and returns its id. Throws JIRA_OUTCOME_UNKNOWN if Jira
 * may have saved it without us seeing the answer, so that nobody posts it twice by accident.
 */
export async function addComment(issue: IssueLink, document: AdfNode): Promise<string> {
  const unknown = (): AppError =>
    new AppError('JIRA_OUTCOME_UNKNOWN', `Jira did not confirm the comment. Look at ${issue.key} before you post it again.`);
  const { status, body } = await request(route`/rest/api/3/issue/${issue.id}/comment`, {
    method: 'POST',
    body: { body: document },
  }).catch((error: unknown) => {
    if (error instanceof AppError && error.code === 'JIRA_NOT_AUTHORIZED') throw error;
    throw unknown();
  });
  if (status === 403 || status === 404) {
    throw new AppError('ISSUE_NOT_READABLE', `${issue.key} does not exist, or you may not comment on it. Nothing was posted.`);
  }
  if (status >= 500 || status === 408) throw unknown();
  if (!succeeded(status)) throw failure(body, status);
  const { id } = (body ?? {}) as { id?: string };
  if (!id) throw unknown();
  return id;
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
