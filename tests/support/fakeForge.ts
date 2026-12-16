/** In-memory stand-ins for Forge KVS and Jira REST, shared by all tests. */

export interface FakeIssue {
  id: string;
  key: string;
  summary: string;
  status: string;
  labels?: string[];
  creator: string;
  created: string;
  /** Accounts that may read it. Undefined means everyone. */
  visibleTo?: string[];
  blocks: string[];
}

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

/** Makes matching Jira requests fail. With `afterEffect`, Jira does the work and only the answer is lost. */
export interface Fault {
  path: RegExp;
  method?: string;
  answer: number | 'network' | 'notAuthorized';
  afterEffect?: boolean;
}

const storage = new Map<string, string>();

export const forge = {
  storage,
  issues: new Map<string, FakeIssue>(),
  comments: [] as Array<{ id: string; issueId: string; author: string; body: any }>,
  requests: [] as RecordedRequest[],
  jiraDown: false,
  faults: [] as Fault[],
  linkTypes: [{ id: '1', name: 'Relates', outward: 'relates to' }, { id: '2', name: 'Blocks', outward: 'blocks' }],
  /** Optional fields on every create screen. */
  optionalFields: ['description'],
  /** Jira rejects new work items with a matching summary. */
  rejectSummary: undefined as RegExp | undefined,
  /** How many created work items Jira leaves out of its answer. */
  dropFromAnswer: 0,
  /** Work items that Jira's search does not show yet. */
  unindexed: new Set<string>(),
  undeletable: new Set<string>(),
  /** Runs before a value reaches storage, so that a test can hold back one write. */
  beforeSet: undefined as ((key: string, value: any) => Promise<void> | undefined) | undefined,
  /** Account that `asUser()` acts for. Set by the invocation helpers. */
  currentUser: '',
  nextIssueNumber: 1,
  issueTypes: [
    { id: '90001', name: 'Epic', subtask: false, hierarchyLevel: 1, fields: [] as string[] },
    { id: '90002', name: 'Change Request', subtask: false, hierarchyLevel: 0, fields: ['risk'] },
    { id: '90003', name: 'Aufgabe', subtask: false, hierarchyLevel: 0, fields: [] as string[] },
    { id: '90004', name: 'Unteraufgabe', subtask: true, hierarchyLevel: -1, fields: [] as string[] },
  ],
  reset(): void {
    storage.clear();
    this.issues.clear();
    this.comments = [];
    this.requests = [];
    this.jiraDown = false;
    this.faults = [];
    this.linkTypes = [{ id: '1', name: 'Relates', outward: 'relates to' }, { id: '2', name: 'Blocks', outward: 'blocks' }];
    this.optionalFields = ['description'];
    this.rejectSummary = undefined;
    this.dropFromAnswer = 0;
    this.unindexed.clear();
    this.undeletable.clear();
    this.beforeSet = undefined;
    this.currentUser = '';
    this.nextIssueNumber = 1;
  },
  addIssue(issue: Partial<FakeIssue> & { key: string }): FakeIssue {
    const id = issue.id ?? String(10_000 + this.nextIssueNumber++);
    const full: FakeIssue = { summary: issue.key, status: 'To Do', blocks: [], creator: this.currentUser, created: new Date().toISOString(), ...issue, id };
    this.issues.set(id, full);
    return full;
  },
};

/** Gives other invocations a turn, as a real network call does. */
const roundTrip = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The current value of a stored document, without its version and writer. */
export function storedValue(key: string): any {
  return JSON.parse(storage.get(key) ?? 'null')?.value;
}

/** Changes a stored document behind the app's back. */
export function editStored(key: string, edit: (value: any) => void): void {
  const stored = JSON.parse(storage.get(key) as string);
  edit(stored.value);
  for (const copy of [key, `${key}:v:${stored.version}`]) storage.set(copy, JSON.stringify(stored));
}

export const fakeKvs = {
  get: async (key: string): Promise<unknown> => {
    await roundTrip();
    const value = storage.get(key);
    return value === undefined ? undefined : JSON.parse(value);
  },
  set: async (key: string, value: unknown, options?: { keyPolicy?: string }): Promise<void> => {
    await roundTrip();
    await forge.beforeSet?.(key, value);
    if (!/^(?!\s+$)[a-zA-Z0-9:._\s#-]{1,500}$/.test(key)) throw new Error(`Invalid KVS key ${key}`);
    if (options?.keyPolicy === 'FAIL_IF_EXISTS' && storage.has(key)) throw new Error(`Key ${key} already exists`);
    storage.set(key, JSON.stringify(value));
  },
  delete: async (key: string): Promise<void> => {
    await roundTrip();
    storage.delete(key);
  },
};

const json = (status: number, body: unknown): Response =>
  new Response(status === 204 ? null : JSON.stringify(body), { status });

const canRead = (issue: FakeIssue): boolean => !issue.visibleTo || issue.visibleTo.includes(forge.currentUser);

const findIssue = (idOrKey: string): FakeIssue | undefined =>
  [...forge.issues.values()].find((issue) => (issue.id === idOrKey || issue.key === idOrKey) && canRead(issue));

const toJira = (issue: FakeIssue): object => ({
  id: issue.id,
  key: issue.key,
  fields: { summary: issue.summary, labels: issue.labels ?? [], creator: { accountId: issue.creator }, created: issue.created, status: { name: issue.status, statusCategory: { key: issue.status === 'Done' ? 'done' : 'new' } } },
});

function answerJira(method: string, path: string, body: any): Response {
  const [pathname = '', query = ''] = path.split('?');
  if (pathname === '/rest/api/3/issue/bulkfetch') {
    return json(200, {
      issues: (body.issueIdsOrKeys as string[]).flatMap((id) => {
        const issue = findIssue(id);
        return issue ? [toJira(issue)] : [];
      }),
    });
  }
  if (pathname === '/rest/api/3/project/search') {
    return json(200, { values: [{ id: '20001', key: 'LAB', name: 'Soft Robotics Lab', extra: true }] });
  }
  if (pathname === '/rest/api/3/issue/createmeta/20001/issuetypes') {
    return json(200, { issueTypes: forge.issueTypes.map(({ fields: _, ...type }) => type) });
  }
  const typeMatch = pathname.match(/^\/rest\/api\/3\/issue\/createmeta\/20001\/issuetypes\/(\d+)$/);
  if (typeMatch) {
    const type = forge.issueTypes.find((candidate) => candidate.id === typeMatch[1]);
    const required = ['project', 'issuetype', 'summary', ...(type?.fields ?? [])];
    return json(200, {
      fields: [
        ...required.map((fieldId) => ({ fieldId, required: true, hasDefaultValue: false })),
        { fieldId: 'reporter', required: true, hasDefaultValue: true },
        ...forge.optionalFields.map((fieldId) => ({ fieldId, required: false })),
      ],
    });
  }
  if (pathname === '/rest/api/3/issue/bulk') {
    if (body.issueUpdates.length > 50) return json(400, { errorMessages: ['You can create at most 50 issues at once.'] });
    const wanted = body.issueUpdates as Array<{ fields: { summary: string; labels?: string[] } }>;
    const isRejected = ({ fields }: (typeof wanted)[number]): boolean => forge.rejectSummary?.test(fields.summary) ?? false;
    const created = wanted.filter((item) => !isRejected(item)).map(({ fields }) =>
      forge.addIssue({ key: `LAB-${forge.nextIssueNumber}`, summary: fields.summary, ...(fields.labels ? { labels: fields.labels } : {}) }),
    );
    return json(201, { issues: created.slice(forge.dropFromAnswer).map(({ id, key }) => ({ id, key })), errors: wanted.flatMap((item, failedElementNumber) => (isRejected(item) ? [{ failedElementNumber, status: 400, elementErrors: { errorMessages: ['Simulated rejection.'] } }] : [])) });
  }
  if (pathname === '/rest/api/3/issueLinkType') {
    return json(200, { issueLinkTypes: forge.linkTypes });
  }
  if (pathname === '/rest/api/3/issueLink') {
    forge.issues.get(body.inwardIssue.id)?.blocks.push(body.outwardIssue.id);
    return json(201, null);
  }
  if (pathname === '/rest/api/3/search/jql') {
    const [, marker = ''] = body.jql.match(/^project = \d+ AND creator = currentUser\(\) AND \(labels = "([a-z0-9-]+)" OR summary ~ "\\"\1\\""\)$/) ?? [];
    if (!marker) return json(400, { errorMessages: [`Unexpected JQL ${body.jql}`] });
    const hits = [...forge.issues.values()].filter(
      (issue) => canRead(issue) && !forge.unindexed.has(issue.id) && (issue.labels?.includes(marker) || issue.summary.includes(marker)),
    );
    return json(200, { issues: hits.map(toJira), isLast: true });
  }
  const commentMatch = pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/);
  if (commentMatch && method === 'POST') {
    const issue = findIssue(decodeURIComponent(commentMatch[1] as string));
    if (!issue) return json(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
    if (body.body?.type !== 'doc' || body.body.version !== 1) return json(400, { errorMessages: ['Comment body is not valid!'] });
    if (JSON.stringify(body.body).length > 32_767) return json(400, { errorMessages: ['The entered text is too long.'] });
    const comment = { id: String(50_001 + forge.comments.length), issueId: issue.id, author: forge.currentUser, body: body.body };
    forge.comments.push(comment);
    return json(201, { id: comment.id });
  }
  const issueMatch = pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)$/);
  if (issueMatch) {
    const issue = findIssue(decodeURIComponent(issueMatch[1] as string));
    if (!issue) return json(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
    if (method === 'DELETE') {
      if (forge.undeletable.has(issue.id)) return json(403, { errorMessages: ['No delete permission.'] });
      forge.issues.delete(issue.id);
      forge.comments = forge.comments.filter((comment) => comment.issueId !== issue.id);
      return json(204, null);
    }
    if (query.includes('issuelinks')) {
      const type = { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' };
      const blockers = [...forge.issues.values()].filter((other) => other.blocks.includes(issue.id) && canRead(other));
      return json(200, { id: issue.id, key: issue.key, fields: { issuelinks: blockers.map((other) => ({ type, inwardIssue: toJira(other) })), subtasks: [] } });
    }
    return json(200, toJira(issue));
  }
  return json(500, { errorMessages: [`Unexpected request ${method} ${path}`] });
}

export const fakeApi = {
  asUser: () => ({
    requestJira: async (path: string, init?: { method?: string; body?: string }): Promise<Response> => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(init.body) : null;
      forge.requests.push({ method, path, body });
      await roundTrip();
      if (forge.jiraDown) throw new Error('socket hang up');
      const fault = forge.faults.find((entry) => entry.path.test(path) && (entry.method ?? method) === method);
      if (!fault) return answerJira(method, path, body);
      if (fault.afterEffect) answerJira(method, path, body);
      if (fault.answer === 'network') throw new Error('socket hang up');
      if (fault.answer === 'notAuthorized') throw Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });
      return json(fault.answer, { errorMessages: ['Simulated failure.'] });
    },
  }),
};

export const fakeRoute = (parts: TemplateStringsArray, ...values: unknown[]): string =>
  parts.reduce((path, part, position) => `${path}${encodeURIComponent(String(values[position - 1]))}${part}`);
