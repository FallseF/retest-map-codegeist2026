/** In-memory stand-ins for Forge KVS, Jira REST and Teamwork Graph, shared by all tests. */

export interface FakeIssue {
  id: string;
  key: string;
  summary: string;
  status: string;
  /** Accounts that may read it. Undefined means everyone. */
  visibleTo?: string[];
  blocks: string[];
}

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

const storage = new Map<string, string>();

export const forge = {
  storage,
  issues: new Map<string, FakeIssue>(),
  requests: [] as RecordedRequest[],
  graphCalls: [] as Array<{ query: string; variables: unknown; operationName: string | undefined }>,
  /** Answers for Teamwork Graph, in call order. The last one repeats. */
  graphAnswers: [] as Array<() => Response>,
  jiraDown: false,
  undeletable: new Set<string>(),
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
    this.requests = [];
    this.graphCalls = [];
    this.graphAnswers = [];
    this.jiraDown = false;
    this.undeletable.clear();
    this.currentUser = '';
    this.nextIssueNumber = 1;
  },
  addIssue(issue: Partial<FakeIssue> & { key: string }): FakeIssue {
    const id = issue.id ?? String(10_000 + this.nextIssueNumber++);
    const full: FakeIssue = { summary: issue.key, status: 'To Do', blocks: [], ...issue, id };
    this.issues.set(id, full);
    return full;
  },
};

export const fakeKvs = {
  get: async (key: string): Promise<unknown> => {
    const value = storage.get(key);
    return value === undefined ? undefined : JSON.parse(value);
  },
  set: async (key: string, value: unknown): Promise<void> => {
    if (!/^(?!\s+$)[a-zA-Z0-9:._\s#-]{1,500}$/.test(key)) throw new Error(`Invalid KVS key ${key}`);
    storage.set(key, JSON.stringify(value));
  },
  delete: async (key: string): Promise<void> => {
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
  fields: { summary: issue.summary, status: { name: issue.status, statusCategory: { key: issue.status === 'Done' ? 'done' : 'new' } } },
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
        { fieldId: 'description', required: false },
      ],
    });
  }
  if (pathname === '/rest/api/3/issue/bulk') {
    const created = (body.issueUpdates as Array<{ fields: { summary: string } }>).map(({ fields }) =>
      forge.addIssue({ key: `LAB-${forge.nextIssueNumber}`, summary: fields.summary }),
    );
    return json(201, { issues: created.map(({ id, key }) => ({ id, key })), errors: [] });
  }
  if (pathname === '/rest/api/3/issueLinkType') {
    return json(200, { issueLinkTypes: [{ id: '1', name: 'Relates' }, { id: '2', name: 'Blocks' }] });
  }
  if (pathname === '/rest/api/3/issueLink') {
    forge.issues.get(body.inwardIssue.id)?.blocks.push(body.outwardIssue.id);
    return json(201, null);
  }
  const issueMatch = pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)$/);
  if (issueMatch) {
    const issue = findIssue(decodeURIComponent(issueMatch[1] as string));
    if (!issue) return json(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
    if (method === 'DELETE') {
      if (forge.undeletable.has(issue.id)) return json(403, { errorMessages: ['No delete permission.'] });
      forge.issues.delete(issue.id);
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
      if (forge.jiraDown) throw new Error('NEEDS_AUTHENTICATION_ERR');
      return answerJira(method, path, body);
    },
    requestTeamworkGraph: async (query: string, variables: unknown, operationName?: string): Promise<Response> => {
      forge.graphCalls.push({ query, variables, operationName });
      const answer = forge.graphAnswers[Math.min(forge.graphCalls.length, forge.graphAnswers.length) - 1];
      return answer ? answer() : json(200, { data: { jiraWorkItemHierarchy: { edges: [], pageInfo: { hasNextPage: false } } } });
    },
  }),
};

export const fakeRoute = (parts: TemplateStringsArray, ...values: unknown[]): string =>
  parts.reduce((path, part, position) => `${path}${encodeURIComponent(String(values[position - 1]))}${part}`);
