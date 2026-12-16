import Resolver from '@forge/resolver';
import { previewForAccount } from './actions/previewRetest';
import { MAX_REVISION_LENGTH, type CaseRecord } from './engine';
import { AppError } from './errors';
import { listCreatableProjects } from './jira/client';
import { findRelatedIssues } from './jira/related';
import * as cases from './service/cases';
import { readJiraFacts } from './service/jiraFacts';
import * as samples from './service/sampleIssues';
import { postSummaryComment } from './service/summaryComment';
import { CaseStore } from './storage/caseStore';
import { serialize } from './storage/serialize';
import {
  readChoice,
  readIssueKey,
  readOptionalText,
  readRevision,
  readText,
  readTextList,
} from './validation';

type Payload = Record<string, unknown>;

interface Call {
  payload: Payload;
  store: CaseStore;
  /** From the Forge invocation context. Payload values are never used as identity. */
  accountId: string;
}

interface RequestContext {
  accountId?: string;
}

/** The whole page state after a call: case list, open case, and live Jira details. */
async function toView(store: CaseStore, record: CaseRecord | undefined, message?: string, needsAttention = false): Promise<object> {
  const index = await store.readIndex();
  return {
    cases: index.cases,
    case: record ?? null,
    jira: record ? await readJiraFacts(record) : null,
    message: message ?? null,
    needsAttention,
  };
}

const caseIdOf = (payload: Payload): string => readText(payload, 'caseId', 'Case', 40);
const versionOf = (payload: Payload): number | undefined =>
  typeof payload.version === 'number' ? payload.version : undefined;
const linkTargetOf = (payload: Payload): string | null => readOptionalText(payload, 'testId', 'Test') ?? null;

const handlers: Record<string, (call: Call) => Promise<object>> = {
  async open({ store }) {
    const { activeCaseId } = await store.readIndex();
    return toView(store, activeCaseId ? await store.find(activeCaseId) : undefined);
  },
  async loadDemo({ store }) {
    return toView(store, await cases.loadDemo(store));
  },
  async resetDemo({ store }) {
    return toView(store, await cases.resetDemo(store), 'Demo reset to its four original results.');
  },
  async selectCase({ store, payload }) {
    return toView(store, await store.activate(caseIdOf(payload)));
  },
  async createCase({ store, payload }) {
    const title = readText(payload, 'title', 'Case title');
    return toView(store, await cases.createCase(store, title, readOptionalText(payload, 'subject', 'Product or bench') ?? ''));
  },
  async deleteCase({ store, payload }) {
    await cases.deleteCase(store, caseIdOf(payload));
    const { activeCaseId } = await store.readIndex();
    return toView(store, activeCaseId ? await store.find(activeCaseId) : undefined, 'Case deleted.');
  },
  async saveComponent({ store, payload }) {
    const id = readOptionalText(payload, 'id', 'Component');
    return toView(
      store,
      await cases.saveComponent(store, caseIdOf(payload), versionOf(payload), {
        ...(id ? { id } : {}),
        name: readText(payload, 'name', 'Component name', 80),
        currentRevision: readRevision(payload, 'currentRevision', 'Current revision'),
        candidateRevisions: readTextList(payload, 'candidateRevisions', 'Candidate revisions', 20, MAX_REVISION_LENGTH),
        dependsOn: readTextList(payload, 'dependsOn', 'Dependencies'),
      }),
    );
  },
  async deleteComponent({ store, payload }) {
    const id = readText(payload, 'id', 'Component');
    return toView(store, await cases.deleteComponent(store, caseIdOf(payload), versionOf(payload), id));
  },
  async saveTest({ store, payload }) {
    const id = readOptionalText(payload, 'id', 'Test');
    return toView(
      store,
      await cases.saveTest(store, caseIdOf(payload), versionOf(payload), {
        ...(id ? { id } : {}),
        name: readText(payload, 'name', 'Test name', 80),
        dependsOn: readTextList(payload, 'dependsOn', 'Dependencies'),
        procedureRevision: readRevision(payload, 'procedureRevision', 'Procedure revision'),
      }),
    );
  },
  async deleteTest({ store, payload }) {
    const id = readText(payload, 'id', 'Test');
    return toView(store, await cases.deleteTest(store, caseIdOf(payload), versionOf(payload), id));
  },
  async acceptProcedure({ store, payload }) {
    const testId = readText(payload, 'testId', 'Test');
    const revision = readRevision(payload, 'procedureRevision', 'Procedure revision');
    return toView(store, await cases.acceptProcedure(store, caseIdOf(payload), versionOf(payload), testId, revision));
  },
  async recordEvidence({ store, payload }) {
    const note = readOptionalText(payload, 'note', 'Note', 300);
    return toView(
      store,
      await cases.recordEvidence(store, caseIdOf(payload), versionOf(payload), {
        testId: readText(payload, 'testId', 'Test'),
        result: readChoice(payload, 'result', 'Result', ['Pass', 'Fail']),
        componentId: readText(payload, 'componentId', 'Component'),
        targetRevision: readRevision(payload, 'targetRevision', 'Target revision'),
        ...(note ? { note } : {}),
      }),
    );
  },
  async linkIssue({ store, payload }) {
    const key = readIssueKey(payload, 'issueKey');
    return toView(store, await cases.linkIssue(store, caseIdOf(payload), versionOf(payload), linkTargetOf(payload), key));
  },
  async unlinkIssue({ store, payload }) {
    return toView(store, await cases.unlinkIssue(store, caseIdOf(payload), versionOf(payload), linkTargetOf(payload)));
  },
  async listProjects() {
    return { projects: await listCreatableProjects() };
  },
  async createSampleIssues({ store, payload }) {
    const projectId = readText(payload, 'projectId', 'Project', 20);
    if (!/^\d+$/.test(projectId)) throw new AppError('INVALID_INPUT', 'Choose a project from the list.');
    const { record, message, needsAttention } = await samples.createSampleIssues(store, projectId, {
      version: payload.version,
      targets: payload.testIds,
    });
    return toView(store, record, message, needsAttention);
  },
  async deleteSampleIssues({ store, payload }) {
    const { record, message, needsAttention } = await samples.deleteSampleIssues(store, {
      version: payload.version,
      targets: payload.issueKeys,
    });
    return toView(store, record, message, needsAttention);
  },
  async reconcileSampleIssues({ store }) {
    const { record, message, needsAttention } = await samples.reconcileSampleIssues(store);
    return toView(store, record, message, needsAttention);
  },
  async dismissSampleOperation({ store, payload }) {
    const { record, message, needsAttention } = await samples.dismissSampleOperation(store, {
      version: payload.version,
      targets: payload.testIds,
    });
    return toView(store, record, message, needsAttention);
  },
  async dismissUnverifiedIssues({ store, payload }) {
    const issueIds = readTextList(payload, 'issueIds', 'Work items', 100);
    const { record, message, needsAttention } = await samples.dismissUnverifiedIssues(store, versionOf(payload), issueIds);
    return toView(store, record, message, needsAttention);
  },
  async postSummaryComment({ store, payload }) {
    return postSummaryComment(store, caseIdOf(payload), {
      version: payload.version,
      changeIssueKey: payload.changeIssueKey,
      componentId: readText(payload, 'componentId', 'Component'),
      targetRevision: readRevision(payload, 'targetRevision', 'Target revision'),
      text: payload.text,
    });
  },
  async findRelated({ store, payload }) {
    const record = await store.require(caseIdOf(payload));
    if (!record.changeIssue) {
      throw new AppError('INVALID_INPUT', 'Link the change to a Jira work item first.');
    }
    return findRelatedIssues(record.changeIssue);
  },
  async previewTool({ accountId, payload }) {
    return previewForAccount(accountId, payload);
  },
};

/** Handlers that change nothing. All others run one at a time per user. */
const READ_ONLY = new Set(['open', 'listProjects', 'findRelated', 'previewTool']);

/** Turns expected failures into values, so the page can show them instead of a generic crash. */
function guard(name: string, handler: (call: Call) => Promise<object>) {
  return async (request: { payload?: Payload; context: RequestContext }): Promise<object> => {
    try {
      const { accountId } = request.context;
      const store = new CaseStore(accountId);
      const work = (): Promise<object> =>
        handler({
          payload: request.payload ?? {},
          store,
          accountId: store.accountId,
        });
      return { ok: true, data: await (READ_ONLY.has(name) ? work() : serialize(store.accountId, work)) };
    } catch (error) {
      // Forge asks the user for access when this error leaves the function. A value would hide it.
      if (error instanceof AppError && error.code === 'JIRA_NOT_AUTHORIZED' && error.cause) throw error.cause;
      if (error instanceof AppError) return { ok: false, error: { code: error.code, message: error.message } };
      console.error('Resolver failed', error);
      return { ok: false, error: { code: 'UNEXPECTED', message: 'Something went wrong. Reload the page to see the saved state before repeating the step.' } };
    }
  };
}

const resolver = new Resolver();
for (const [name, handler] of Object.entries(handlers)) resolver.define(name, guard(name, handler) as never);

export const resolverNames = Object.keys(handlers);
export const handler = resolver.getDefinitions();
