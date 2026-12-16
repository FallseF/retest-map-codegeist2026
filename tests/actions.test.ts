import { describe, expect, it } from 'vitest';
import type { PreviewSuccess } from '../src/actions/previewRetest';
import { evaluateRetest } from '../src/engine';
import { forge } from './support/fakeForge';
import { ALICE, BOB, call, callAction, callOk, openCase } from './support/invoke';

const F2 = { componentId: 'fixture', targetRevision: 'F2' };

const preview = async (accountId: string, input: object = F2): Promise<PreviewSuccess> => {
  const result = await callAction(accountId, input);
  if (result.status !== 'ok') throw new Error(`${result.status}: ${result.verdictSummary}`);
  return result;
};

const recordPass = async (accountId: string, testId: string, change: object = F2): Promise<any> => {
  const { id, version } = await openCase(accountId);
  return callOk(accountId, 'recordEvidence', { caseId: id, version, testId, result: 'Pass', ...change });
};

describe('preview-retest action', () => {
  it('matches the page evaluation field by field, for every component in the demo', async () => {
    await callOk(ALICE, 'loadDemo');
    const view = await callOk(ALICE, 'open');
    for (const component of view.case.components) {
      for (const targetRevision of [component.currentRevision, ...component.candidateRevisions]) {
        const change = { componentId: component.id, targetRevision };
        const page = evaluateRetest(view.case, change, { unreadableIssueIds: view.jira.unreadableIssueIds });
        const action = await preview(ALICE, { caseId: 'ECO-104', ...change });
        const pagePreview = await callOk(ALICE, 'previewTool', { caseId: 'ECO-104', ...change });
        expect(pagePreview).toEqual(action);
        expect(action.counts).toEqual(page.counts);
        expect(action.tests).toEqual(page.tests.map((test) => Object.fromEntries(Object.keys(action.tests[0]!).map((key) => [key, (test as any)[key]]))));
      }
    }
  });

  it('answers the demo question', async () => {
    await callOk(ALICE, 'loadDemo');
    const result = await preview(ALICE);
    expect(result.verdictSummary).toBe('Fixture: F1 -> F2. 2 of 4 passing tests invalidated. Rerun 2, reusable 2, unknown 0.');
    expect(result.notes).toContain('This is synthetic sample data.');
    expect(result.notes[0]).toContain('No case ID was given. Used ECO-104');
  });

  it('accepts names and casing as a person or a model would write them', async () => {
    await callOk(ALICE, 'loadDemo');
    const expected = await preview(ALICE, { caseId: 'ECO-104', ...F2 });
    expect(await preview(ALICE, { caseId: 'eco-104', componentId: ' Fixture ', targetRevision: 'f2' })).toEqual(expected);
    expect((await preview(ALICE, { componentId: 'Electrical Probe', targetRevision: 'P2' })).change.componentId).toBe('probe');
  });

  it('guides a caller who has no case, and never reports a pass', async () => {
    const result = await callAction(ALICE, F2);
    expect(result.status).toBe('no_case');
    expect(result.tests).toEqual([]);
    expect(result.notes.join(' ')).toContain('Load Realistic Demo Scenario');
    expect(result.notes.join(' ')).toContain('Atlassian Home');
  });

  it('lists valid choices when the component or revision is missing or wrong', async () => {
    await callOk(ALICE, 'loadDemo');
    const wrong = await callAction(ALICE, { componentId: 'gripper', targetRevision: 'G2' });
    expect(wrong).toMatchObject({ status: 'needs_input', options: { components: [{ componentId: 'fixture' }, {}, {}, {}] } });
    const noRevision = await callAction(ALICE, { componentId: 'fixture' });
    expect(noRevision).toMatchObject({ status: 'needs_input', verdictSummary: 'Name the revision Fixture changes to. It is at F1 now.' });
  });

  it('survives odd input from a model', async () => {
    await callOk(ALICE, 'loadDemo');
    for (const input of [undefined, {}, { caseId: 5, componentId: ['fixture'], targetRevision: null }, { ...F2, caseId: '../x' }]) {
      const result = await callAction(ALICE, input as object);
      expect(result.status).toBe('needs_input');
    }
  });

  it('rejects a call without an account', async () => {
    expect(await callAction(undefined, F2)).toMatchObject({ status: 'needs_input', verdictSummary: expect.stringContaining('signed-in') });
  });

  it('stays under 20 KB with a full case and says what it left out', async () => {
    const { case: record } = await callOk(ALICE, 'createCase', { title: 'Large case' });
    await callOk(ALICE, 'saveComponent', { caseId: record.id, name: 'Fixture', currentRevision: 'F1', candidateRevisions: ['F2'] });
    const key = `user:${ALICE}:case:${record.id}`;
    const stored = JSON.parse(forge.storage.get(key)!);
    for (let number = 1; number <= 100; number += 1) {
      stored.tests.push({ id: `t${number}`, name: `Long running endurance test number ${number}`, dependsOn: ['fixture'], procedureRevision: 'v1', acceptedProcedureRevisions: [] });
    }
    forge.storage.set(key, JSON.stringify(stored));
    const started = performance.now();
    const result = await preview(ALICE);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(20_000);
    expect(result.counts.total).toBe(100);
    expect(result.tests.length).toBeLessThan(100);
    expect(result.notes.join(' ')).toContain(`${100 - result.tests.length} of 100 tests are left out`);
  });
});

describe('demo case', () => {
  it('loading twice keeps one case and the results recorded so far', async () => {
    await callOk(ALICE, 'loadDemo');
    await recordPass(ALICE, 'bend-displacement');
    const view = await callOk(ALICE, 'loadDemo');
    expect(view.cases).toHaveLength(1);
    expect(view.case.evidence).toHaveLength(5);
    expect(view.case.tests).toHaveLength(4);
  });

  it('goes 4 -> 2 -> 1 and back to the start on reset', async () => {
    await callOk(ALICE, 'loadDemo');
    expect((await preview(ALICE, { ...F2, targetRevision: 'F1' })).counts.reusable).toBe(4);
    expect((await preview(ALICE)).counts.rerun).toBe(2);
    await recordPass(ALICE, 'bend-displacement');
    expect((await preview(ALICE)).counts.rerun).toBe(1);
    await callOk(ALICE, 'resetDemo');
    expect((await preview(ALICE)).counts.rerun).toBe(2);
  });

  it('reset leaves other people and other cases alone', async () => {
    await callOk(BOB, 'loadDemo');
    await recordPass(BOB, 'bend-displacement');
    await callOk(ALICE, 'createCase', { title: 'Mine' });
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'resetDemo');
    expect((await preview(BOB)).counts.rerun).toBe(1);
    expect((await callOk(ALICE, 'open')).cases.map((entry: any) => entry.kind)).toEqual(['live', 'sample']);
  });
});

describe('account isolation', () => {
  it('a case id from another account is rejected by every entry point', async () => {
    const { case: secret } = await callOk(BOB, 'createCase', { title: 'Confidential bench' });
    await callOk(ALICE, 'loadDemo');
    const viaAction = await callAction(ALICE, { caseId: secret.id, ...F2 });
    expect(viaAction).toMatchObject({ status: 'needs_input', tests: [] });
    expect(JSON.stringify(viaAction)).not.toContain('Confidential');
    const attempts = ['selectCase', 'deleteCase', 'findRelated', 'linkIssue', 'unlinkIssue', 'deleteComponent', 'deleteTest', 'recordEvidence', 'saveComponent', 'saveTest', 'acceptProcedure'];
    for (const name of attempts) {
      const answer = await call(ALICE, name, {
        caseId: secret.id, id: 'x', testId: 'x', name: 'x', issueKey: 'LAB-1', result: 'Pass', currentRevision: '1', procedureRevision: 'v1', ...F2,
      });
      expect(answer, name).toMatchObject({ ok: false, error: { code: 'CASE_NOT_FOUND' } });
    }
    expect((await openCase(BOB)).version).toBe(1);
  });

  it('ignores an account id sent as input or by the page', async () => {
    await callOk(BOB, 'loadDemo');
    const result = await callAction(ALICE, { ...F2, accountId: BOB, context: { accountId: BOB } } as object);
    expect(result.status).toBe('no_case');
    expect((await callOk(ALICE, 'open', { accountId: BOB })).cases).toEqual([]);
    expect([...forge.storage.keys()].every((key) => key.startsWith(`user:${BOB}:`))).toBe(true);
  });

  it('rejects a resolver call without an account', async () => {
    expect(await call(undefined, 'loadDemo')).toMatchObject({ ok: false, error: { code: 'NOT_SIGNED_IN' } });
  });
});

describe('live case', () => {
  const build = async (): Promise<any> => {
    const { case: created } = await callOk(ALICE, 'createCase', { title: 'Camera mount redesign', subject: 'Bench 2' });
    const caseId = created.id;
    await callOk(ALICE, 'saveComponent', { caseId, name: 'Mount', currentRevision: 'M1', candidateRevisions: ['M2', 'M1'] });
    await callOk(ALICE, 'saveComponent', { caseId, name: 'Camera Rig', currentRevision: 'A', dependsOn: ['mount'] });
    return (await callOk(ALICE, 'saveTest', { caseId, name: 'Focus Test', dependsOn: ['camera-rig'], procedureRevision: 'v1' })).case;
  };

  it('can be built from nothing to a verdict', async () => {
    const record = await build();
    expect(record).toMatchObject({ kind: 'live', components: [{ id: 'mount', candidateRevisions: ['M2'] }, { id: 'camera-rig' }] });
    expect((await preview(ALICE, { componentId: 'mount', targetRevision: 'M1' })).tests[0]!.reasonCode).toBe('MISSING_EVIDENCE');
    await recordPass(ALICE, 'focus-test', { componentId: 'mount', targetRevision: 'M1' });
    const after = await preview(ALICE, { componentId: 'mount', targetRevision: 'M2' });
    expect(after.dataSource).toBe('live');
    expect(after.tests[0]).toMatchObject({ reasonCode: 'DEPENDENCY_CHANGED', causalPath: ['Mount (M1 -> M2)', 'Camera Rig (A)', 'Focus Test'] });
  });

  it('deleting a component turns dependent tests Unknown', async () => {
    const { id: caseId } = await build();
    await recordPass(ALICE, 'focus-test', { componentId: 'mount', targetRevision: 'M1' });
    await callOk(ALICE, 'deleteComponent', { caseId, id: 'mount' });
    expect((await preview(ALICE, { componentId: 'camera-rig', targetRevision: 'A' })).tests[0]!.reasonCode).toBe('MISSING_DEPENDENCY');
  });

  it('raising the procedure revision needs a confirmation, and raising it again needs another', async () => {
    const { id: caseId } = await build();
    const change = { componentId: 'mount', targetRevision: 'M1' };
    const reason = async (): Promise<string> => (await preview(ALICE, change)).tests[0]!.reasonCode;
    const saveProcedure = (procedureRevision: string): Promise<any> =>
      callOk(ALICE, 'saveTest', { caseId, id: 'focus-test', name: 'Focus Test', dependsOn: ['camera-rig'], procedureRevision });
    await recordPass(ALICE, 'focus-test', change);
    await saveProcedure('v2');
    expect(await reason()).toBe('PROCEDURE_DRIFT');
    await callOk(ALICE, 'acceptProcedure', { caseId, testId: 'focus-test', procedureRevision: 'v1' });
    expect(await reason()).toBe('REUSABLE_MATCH');
    await saveProcedure('v3');
    expect(await reason()).toBe('PROCEDURE_DRIFT');
  });

  it('refuses a result for a test whose dependencies are broken', async () => {
    const { id: caseId } = await build();
    await callOk(ALICE, 'saveComponent', { caseId, id: 'mount', name: 'Mount', currentRevision: 'M1', dependsOn: ['camera-rig'] });
    expect((await preview(ALICE, { componentId: 'mount', targetRevision: 'M1' })).tests[0]!.reasonCode).toBe('CYCLE_DETECTED');
    const answer = await call(ALICE, 'recordEvidence', { caseId, testId: 'focus-test', result: 'Pass', componentId: 'mount', targetRevision: 'M1' });
    expect(answer).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  });

  it('a result under a custom revision registers that revision', async () => {
    await build();
    const view = await recordPass(ALICE, 'focus-test', { componentId: 'mount', targetRevision: 'M7' });
    expect(view.case.components[0].candidateRevisions).toEqual(['M2', 'M7']);
  });

  it('rejects an edit made from a stale tab', async () => {
    const record = await build();
    await recordPass(ALICE, 'focus-test', { componentId: 'mount', targetRevision: 'M1' });
    const stale = await call(ALICE, 'deleteTest', { caseId: record.id, version: record.version, id: 'focus-test' });
    expect(stale).toMatchObject({ ok: false, error: { code: 'CASE_CHANGED' } });
    expect((await openCase(ALICE)).tests).toHaveLength(1);
  });

  it.each([
    ['createCase', { title: '  ' }],
    ['saveComponent', { name: 'Mount', currentRevision: 'X' }],
    ['saveComponent', { name: 'New', currentRevision: '' }],
    ['saveComponent', { name: 'New', currentRevision: '1', dependsOn: 'mount' }],
    ['recordEvidence', { testId: 'focus-test', result: 'Maybe', componentId: 'mount', targetRevision: 'M1' }],
    ['recordEvidence', { testId: 'nope', result: 'Pass', componentId: 'mount', targetRevision: 'M1' }],
    ['linkIssue', { issueKey: '../../admin' }],
    ['createSampleIssues', { projectId: 'LAB/../x' }],
  ])('%s rejects %j', async (name, payload) => {
    const { id: caseId } = await build();
    expect(await call(ALICE, name, { caseId, ...payload })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  });

  it('deletes only the chosen case', async () => {
    const record = await build();
    await callOk(ALICE, 'loadDemo');
    const view = await callOk(ALICE, 'deleteCase', { caseId: record.id });
    expect(view.cases.map((entry: any) => entry.id)).toEqual(['ECO-104']);
    expect([...forge.storage.keys()].some((key) => key.includes(record.id))).toBe(false);
  });
});

describe('Jira work items', () => {
  const link = async (accountId: string, testId: string, issueKey: string): Promise<any> => {
    const { id, version } = await openCase(accountId);
    return callOk(accountId, 'linkIssue', { caseId: id, version, testId, issueKey });
  };

  it('links a readable work item and shows its live status without storing it', async () => {
    const issue = forge.addIssue({ key: 'LAB-7', status: 'Done', summary: 'Camera check' });
    await callOk(ALICE, 'loadDemo');
    const view = await link(ALICE, 'visual-inspection', 'lab-7');
    expect(view.jira.issues).toEqual([{ id: issue.id, key: 'LAB-7', summary: 'Camera check', status: 'Done', statusCategory: 'done' }]);
    expect([...forge.storage.values()].join()).not.toContain('Camera check');
  });

  it('does not link a work item the caller cannot read', async () => {
    forge.addIssue({ key: 'SEC-1', visibleTo: [BOB] });
    await callOk(ALICE, 'loadDemo');
    expect(await call(ALICE, 'linkIssue', { caseId: 'ECO-104', issueKey: 'SEC-1' })).toMatchObject({ ok: false, error: { code: 'ISSUE_NOT_READABLE' } });
  });

  it('lost access turns the test Unknown on the page and in the action alike', async () => {
    const issue = forge.addIssue({ key: 'LAB-7' });
    await callOk(ALICE, 'loadDemo');
    await link(ALICE, 'visual-inspection', 'LAB-7');
    issue.visibleTo = [BOB];
    const view = await callOk(ALICE, 'open');
    expect(view.jira.unreadableIssueIds).toEqual([issue.id]);
    const action = await preview(ALICE);
    expect(action.tests[3]).toMatchObject({ verdict: 'Unknown', reasonCode: 'SOURCE_UNREADABLE' });
    expect(evaluateRetest(view.case, F2, view.jira).tests[3]!.reasonCode).toBe('SOURCE_UNREADABLE');
  });

  it('says so when Jira cannot be reached', async () => {
    forge.addIssue({ key: 'LAB-7' });
    await callOk(ALICE, 'loadDemo');
    await link(ALICE, 'visual-inspection', 'LAB-7');
    forge.jiraDown = true;
    expect((await preview(ALICE)).notes.join(' ')).toContain('not re-checked');
    expect(await call(ALICE, 'listProjects')).toMatchObject({ ok: false, error: { code: 'JIRA_UNAVAILABLE' } });
  });

  it('creates sample work items with a type the project really allows, once', async () => {
    await callOk(ALICE, 'loadDemo');
    const { projects } = await callOk(ALICE, 'listProjects');
    expect(projects).toEqual([{ id: '20001', key: 'LAB', name: 'Soft Robotics Lab' }]);
    const view = await callOk(ALICE, 'createSampleIssues', { projectId: projects[0].id });
    expect(forge.issues.size).toBe(5);
    const bulk = forge.requests.find((request) => request.path === '/rest/api/3/issue/bulk')!;
    expect(new Set((bulk.body as any).issueUpdates.map((item: any) => item.fields.issuetype.id))).toEqual(new Set(['90003']));
    expect(view.case.changeIssue.key).toBe('LAB-1');
    expect(view.case.tests.map((test: any) => test.issue.key)).toEqual(['LAB-2', 'LAB-3', 'LAB-4', 'LAB-5']);
    await callOk(ALICE, 'createSampleIssues', { projectId: projects[0].id });
    expect(forge.issues.size).toBe(5);
  });

  it('reset keeps the created work items linked, and cleanup deletes only those', async () => {
    const own = forge.addIssue({ key: 'LAB-900' });
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'createSampleIssues', { projectId: '20001' });
    const reset = await callOk(ALICE, 'resetDemo');
    expect(reset.case.createdIssues).toHaveLength(5);
    expect(reset.case.tests[0].issue).toBeDefined();
    const { version } = reset.case;
    await callOk(ALICE, 'unlinkIssue', { caseId: 'ECO-104', version, testId: 'visual-inspection' });
    await link(ALICE, 'visual-inspection', 'LAB-900');
    const cleaned = await callOk(ALICE, 'deleteSampleIssues');
    expect([...forge.issues.keys()]).toEqual([own.id]);
    expect(cleaned.case.createdIssues).toEqual([]);
    expect(cleaned.case.changeIssue).toBeUndefined();
    expect(cleaned.case.tests.map((test: any) => test.issue?.key)).toEqual([undefined, undefined, undefined, 'LAB-900']);
  });

  it('keeps track of a work item Jira refuses to delete', async () => {
    await callOk(ALICE, 'loadDemo');
    const view = await callOk(ALICE, 'createSampleIssues', { projectId: '20001' });
    forge.undeletable.add(view.case.createdIssues[0].id);
    const cleaned = await callOk(ALICE, 'deleteSampleIssues');
    expect(cleaned.case.createdIssues).toHaveLength(1);
    expect(cleaned.message).toContain('did not allow deleting LAB-1');
    expect(await call(ALICE, 'deleteCase', { caseId: 'ECO-104' })).toMatchObject({ ok: false, error: { code: 'CLEANUP_REQUIRED' } });
  });
});

describe('related work items', () => {
  const graph = (body: object, status = 200) => (): Response => new Response(JSON.stringify(body), { status });
  const hit = (id: string): object => ({
    data: { jiraWorkItemHierarchy: { edges: [{ node: { id: `ari:cloud:jira:site:issue/${id}`, summary: 'x' } }], pageInfo: { hasNextPage: false } } },
  });
  const empty = { data: { jiraWorkItemHierarchy: { edges: [], pageInfo: { hasNextPage: false } } } };

  const prepare = async (): Promise<void> => {
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'createSampleIssues', { projectId: '20001' });
  };
  const find = (): Promise<any> => callOk(ALICE, 'findRelated', { caseId: 'ECO-104' });

  it('uses Teamwork Graph with the required operation name and the site id from the runtime', async () => {
    await prepare();
    const extra = forge.addIssue({ key: 'LAB-50', summary: 'Leak test' });
    forge.graphAnswers = [graph(hit(extra.id))];
    const result = await find();
    expect(result).toMatchObject({ source: 'Teamwork Graph', issues: [{ key: 'LAB-50', summary: 'Leak test' }] });
    const [first] = forge.graphCalls;
    expect(first!.operationName).toBe('retestmap_workItemHierarchy');
    expect(first!.query).toContain('query retestmap_workItemHierarchy(');
    expect(first!.query).toMatch(/\bsummary\b/);
    expect(first!.query).not.toMatch(/\btitle\b/);
    expect((first!.variables as any).id).toMatch(/^ari:cloud:jira:11111111-2222-3333-4444-555555555555:issue\/\d+$/);
  });

  it('retries once', async () => {
    await prepare();
    const extra = forge.addIssue({ key: 'LAB-50' });
    forge.graphAnswers = [graph({ errors: [{ message: 'User is not permitted to query this organization' }] }), graph(hit(extra.id))];
    expect((await find()).source).toBe('Teamwork Graph');
    expect(forge.graphCalls).toHaveLength(2);
  });

  it.each([
    ['empty answers', graph(empty), 'returned no work items'],
    ['GraphQL errors', graph({ errors: [{ message: 'not permitted' }] }), 'not permitted'],
    ['HTTP errors', graph({}, 502), 'status 502'],
  ])('falls back to Jira links after %s and says why', async (_name, answer, reason) => {
    await prepare();
    forge.graphAnswers = [answer];
    const result = await find();
    expect(forge.graphCalls).toHaveLength(2);
    expect(result.source).toBe('Jira REST fallback');
    expect(result.note).toContain(reason);
    expect(result.issues.map((issue: any) => [issue.key, issue.relation])).toEqual([
      ['LAB-2', 'is blocked by'], ['LAB-3', 'is blocked by'], ['LAB-4', 'is blocked by'], ['LAB-5', 'is blocked by'],
    ]);
  });
});
