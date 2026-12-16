import { describe, expect, it } from 'vitest';
import { buildDemoCase } from '../src/demo/scenario';
import { buildSummaryComment, evaluateRetest, MAX_DOCUMENT_LENGTH, type AdfNode, type CaseRecord } from '../src/engine';
import { editStored, forge, storedValue } from './support/fakeForge';
import { ALICE, BOB, call, callOk, createSamples, deleteSamples, openCase } from './support/invoke';
import { Page } from './support/page';

const DEMO = 'ECO-104';
const DEMO_KEY = `user:${ALICE}:case:${DEMO}`;
const F2 = { componentId: 'fixture', targetRevision: 'F2' };
const HEADING = 'Post retest summary to change work item';
const COMMENT = /\/comment$/;

const demo = (): CaseRecord => buildDemoCase('2026-12-16T00:00:00.000Z');
const textsOf = (node: AdfNode): string[] => (node.text === undefined ? (node.content ?? []).flatMap(textsOf) : [node.text]);
const previewOf = (record: CaseRecord, change = F2): string => buildSummaryComment(record, evaluateRetest(record, change)).text;

describe('summary comment: content', () => {
  it('lists the change, the counts, and the grounds of every verdict', () => {
    expect(previewOf(demo())).toBe(`Retest summary
Synthetic sample data from the Retest Map demo. These are not real test results.
Case: ECO-104: Fixture Upgrade F1 -> F2 (ECO-104)
Change: Fixture F1 -> F2
Fixture: F1 -> F2. 2 of 4 passing tests invalidated. Rerun 2, reusable 2, unknown 0.
Rerun (2)
- Bend Displacement Test: DEPENDENCY_CHANGED. Path: Fixture (F1 -> F2) -> Bend Measurement Rig (R1) -> Bend Displacement Test. Evidence: EV-1.
- Cyclic Fatigue Test (10k): DEPENDENCY_CHANGED. Path: Fixture (F1 -> F2) -> Bend Measurement Rig (R1) -> Cyclic Fatigue Test (10k). Evidence: EV-2.
Reusable (2)
- Electrical Continuity Test: REUSABLE_MATCH. Path: Electrical Probe (P1) -> Electrical Continuity Test. Evidence: EV-3.
- Visual Inspection: REUSABLE_MATCH. Path: Camera (C1) -> Visual Inspection. Evidence: EV-4.
Posted from Retest Map. It covers only the dependencies registered there and does not approve a change or a release.`);
  });

  it('the Jira document says the same as the preview, line by line', () => {
    const record = demo();
    record.evidence = record.evidence.slice(1);
    const { text, document } = buildSummaryComment(record, evaluateRetest(record, { ...F2, targetRevision: 'F9' }));
    expect(text).toContain('Unknown (1)\n- Bend Displacement Test: MISSING_EVIDENCE.');
    expect(text).toContain('Evidence: none.');
    expect(text).toContain('Notes\n- 1 test could not be decided. Unknown is not a pass.\n- F9 is not a registered revision of Fixture.');
    expect(textsOf(document)).toEqual(text.split('\n').map((line) => line.replace(/^- /, '')));
    expect(document).toMatchObject({ type: 'doc', version: 1 });
  });

  it('calls only the demo synthetic, and never includes a typed note', () => {
    const record = demo();
    expect(record.evidence[0]!.note).toContain('12.4 mm');
    expect(previewOf(record)).not.toContain('12.4 mm');
    expect(previewOf({ ...record, kind: 'live' })).not.toContain('Synthetic');
  });

  it('stays below the Jira limit, drops reusable tests first, and says so', () => {
    const record = demo();
    const camera = record.tests[3]!;
    const bend = record.tests[0]!;
    record.tests = Array.from({ length: 100 }, (_, index) => ({ ...(index % 10 === 0 ? bend : camera), id: `t${index}`, name: `${'試験'.repeat(36)} ${index}` }));
    record.evidence = record.tests.map((test, index) => ({ ...record.evidence[index % 10 === 0 ? 0 : 3]!, id: `EV-${index}`, testId: test.id }));
    const { text, document } = buildSummaryComment(record, evaluateRetest(record, F2));
    expect(JSON.stringify(document).length).toBeLessThanOrEqual(MAX_DOCUMENT_LENGTH);
    expect(text.match(/DEPENDENCY_CHANGED/g)).toHaveLength(10);
    const shown = text.match(/^- .*Evidence: /gm)!.length;
    expect(shown).toBeLessThan(100);
    expect(text).toContain(`${100 - shown} of 100 tests are left out to keep this comment short. The counts cover all of them.`);
    expect(text).toContain('Reusable (90)');
  });
});

describe('summary comment: posting', () => {
  const linkChange = async (): Promise<any> => {
    forge.addIssue({ key: 'LAB-60' });
    await callOk(ALICE, 'loadDemo');
    return (await callOk(ALICE, 'linkIssue', { caseId: DEMO, issueKey: 'LAB-60' })).case;
  };
  const payloadFor = (record: CaseRecord, change = F2): any => ({
    caseId: DEMO, version: record.version, changeIssueKey: record.changeIssue?.key, ...change, text: previewOf(record, change),
  });

  it('posts the document as the current user and stores nothing', async () => {
    const record = await linkChange();
    const before = new Map(forge.storage);
    expect(await callOk(ALICE, 'postSummaryComment', payloadFor(record))).toEqual({ commentId: '50001', issueKey: 'LAB-60' });
    expect(forge.comments).toHaveLength(1);
    expect(forge.comments[0]).toMatchObject({ issueId: record.changeIssue.id, author: ALICE });
    expect(forge.comments[0]!.body).toEqual(buildSummaryComment(record, evaluateRetest(record, F2)).document);
    expect(new Map(forge.storage)).toEqual(before);
  });

  it.each([
    ['an older version', (payload: any) => ({ ...payload, version: payload.version - 1 }), 'CASE_CHANGED'],
    ['no version', (payload: any) => ({ ...payload, version: undefined }), 'CASE_CHANGED'],
    ['another work item', (payload: any) => ({ ...payload, changeIssueKey: 'LAB-61' }), 'CASE_CHANGED'],
    ['no work item', (payload: any) => ({ ...payload, changeIssueKey: undefined }), 'CASE_CHANGED'],
    ['another change than previewed', (payload: any) => ({ ...payload, componentId: 'camera', targetRevision: 'C2' }), 'CASE_CHANGED'],
    ['a text that was altered', (payload: any) => ({ ...payload, text: `${payload.text} Approved.` }), 'CASE_CHANGED'],
    ['no text', (payload: any) => ({ ...payload, text: undefined }), 'CASE_CHANGED'],
    ['the current revision', (payload: any) => ({ ...payload, targetRevision: 'f1' }), 'INVALID_INPUT'],
    ['an unknown component', (payload: any) => ({ ...payload, componentId: 'gripper' }), 'INVALID_INPUT'],
  ])('posts nothing for %s', async (_name, alter, code) => {
    const payload = alter(payloadFor(await linkChange()));
    expect(await call(ALICE, 'postSummaryComment', payload)).toMatchObject({ ok: false, error: { code } });
    expect(forge.requests.filter(({ path }) => COMMENT.test(path))).toEqual([]);
  });

  it('posts nothing without a linked change, and nothing for a case of someone else', async () => {
    const { case: record } = await callOk(ALICE, 'loadDemo');
    expect(await call(ALICE, 'postSummaryComment', payloadFor(record))).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT', message: expect.stringContaining('Link the change') } });
    expect(await call(BOB, 'postSummaryComment', payloadFor(record))).toMatchObject({ ok: false, error: { code: 'CASE_NOT_FOUND' } });
    expect(forge.comments).toEqual([]);
  });

  it('posts nothing when a linked test became unreadable after the preview', async () => {
    await linkChange();
    const hidden = forge.addIssue({ key: 'LAB-70' });
    const { case: record } = await callOk(ALICE, 'linkIssue', { caseId: DEMO, testId: 'visual-inspection', issueKey: 'LAB-70' });
    const payload = payloadFor(record);
    hidden.visibleTo = [BOB];
    expect(await call(ALICE, 'postSummaryComment', payload)).toMatchObject({ ok: false, error: { code: 'CASE_CHANGED', message: expect.stringContaining('different from the preview') } });
    expect(forge.comments).toEqual([]);
  });

  it.each([
    [403, 'ISSUE_NOT_READABLE', 'Nothing was posted'],
    [404, 'ISSUE_NOT_READABLE', 'Nothing was posted'],
    [401, 'JIRA_NOT_AUTHORIZED', 'Simulated failure'],
    [400, 'JIRA_UNAVAILABLE', 'Simulated failure'],
    [502, 'JIRA_OUTCOME_UNKNOWN', 'Look at LAB-60 before you post it again'],
    ['network', 'JIRA_OUTCOME_UNKNOWN', 'Look at LAB-60 before you post it again'],
  ] as const)('explains the answer %s from Jira', async (answer, code, message) => {
    const payload = payloadFor(await linkChange());
    forge.faults = [{ path: COMMENT, answer }];
    expect(await call(ALICE, 'postSummaryComment', payload)).toMatchObject({ ok: false, error: { code, message: expect.stringContaining(message) } });
  });

  it('lets Forge ask for access when the user has not granted it', async () => {
    const payload = payloadFor(await linkChange());
    forge.faults = [{ path: COMMENT, answer: 'notAuthorized' }];
    await expect(call(ALICE, 'postSummaryComment', payload)).rejects.toMatchObject({ name: 'NEEDS_AUTHENTICATION_ERR' });
  });
});

describe('summary comment: page', () => {
  const preview = (page: Page): string | undefined => page.all('CodeBlock').map((node) => node.props.text).find((text) => text.startsWith('Retest summary'));
  const withSamples = async (): Promise<Page> => {
    await callOk(ALICE, 'loadDemo');
    await createSamples(ALICE);
    return Page.open(ALICE);
  };

  it('shows the full text before it posts exactly that text', async () => {
    const page = await withSamples();
    expect(page.text()).toContain(HEADING);
    expect(page.button('Post comment to LAB-1').props.isDisabled).toBe(true);
    await page.click('F1 -> F2');
    const shown = preview(page)!;
    expect(shown).toContain('Rerun (2)');
    expect(forge.comments).toEqual([]);
    await page.click('Post comment to LAB-1');
    expect(page.text()).toContain('Posted comment 50001 to LAB-1');
    expect(page.all('Link').some((node) => node.props.href === '/browse/LAB-1?focusedCommentId=50001')).toBe(true);
    expect(textsOf(forge.comments[0]!.body)).toEqual(shown.split('\n').map((line) => line.replace(/^- /, '')));
    expect(page.button('Post comment to LAB-1').props.isDisabled).toBe(true);
    await deleteSamples(ALICE);
    expect(forge.comments).toEqual([]);
  });

  it('shows the preview without a linked change, but cannot post it', async () => {
    await callOk(ALICE, 'loadDemo');
    const page = await Page.open(ALICE);
    expect(preview(page)).toBeUndefined();
    await page.click('F1 -> F2');
    expect(preview(page)).toContain('Change: Fixture F1 -> F2');
    expect(page.button('Post comment').props.isDisabled).toBe(true);
  });

  it.each([
    ['another change is selected', (page: Page) => page.click('F1 (current)')],
    ['a result is recorded', (page: Page) => page.click('Record New Pass')],
    ['the change is unlinked', (page: Page) => page.click('Unlink')],
    ['the demo is reset', (page: Page) => page.click('Reset Demo')],
  ])('removes the confirmation when %s', async (_name, act) => {
    const page = await withSamples();
    await page.click('F1 -> F2');
    await page.click('Post comment to LAB-1');
    expect(page.text()).toContain('Posted comment');
    await act(page);
    expect(page.text()).not.toContain('Posted comment');
  });

  it('does not bring the confirmation back with the same selection', async () => {
    const page = await withSamples();
    await page.click('F1 -> F2');
    await page.click('Post comment to LAB-1');
    await page.click('F1 (current)');
    await page.click('F1 -> F2');
    expect(page.text()).not.toContain('Posted comment');
    expect(page.button('Post comment to LAB-1').props.isDisabled).toBe(false);
  });

  it('an old tab posts nothing and shows the new preview', async () => {
    const page = await withSamples();
    await page.click('F1 -> F2');
    await callOk(ALICE, 'recordEvidence', { caseId: DEMO, testId: 'bend-displacement', result: 'Pass', ...F2 });
    await page.click('Post comment to LAB-1');
    expect(forge.comments).toEqual([]);
    expect(page.text()).toContain('updated in another tab, so nothing was posted');
    expect(preview(page)).toContain('Rerun 1, reusable 3, unknown 0.');
    await page.click('Post comment to LAB-1');
    expect(forge.comments).toHaveLength(1);
  });

  it('shows no preview while the selected revision is ambiguous', async () => {
    const page = await withSamples();
    await page.type('custom-revision', 'Ab');
    await page.click('Try');
    editStored(DEMO_KEY, (stored) => { stored.components[0].candidateRevisions = ['ab', 'AB']; });
    expect(storedValue(DEMO_KEY).components[0].candidateRevisions).toEqual(['ab', 'AB']);
    await page.click('Post comment to LAB-1');
    expect(forge.comments).toEqual([]);
    expect(preview(page)).toBeUndefined();
    expect((await openCase(ALICE)).changeIssue!.key).toBe('LAB-1');
  });
});
