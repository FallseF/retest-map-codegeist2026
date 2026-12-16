/** One block per finding of the independent reviews: first of commit 01daab9, then of b676975. Last, the first run on a real site. */
import { describe, expect, it, vi } from 'vitest';
import { MAX_PAYLOAD_BYTES, type PreviewSuccess } from '../src/actions/previewRetest';
import { evaluateRetest } from '../src/engine';
import { editStored, forge, storedValue } from './support/fakeForge';
import {
  ALICE, BOB, call, callAction, callOk, createSamples, deleteSamples, listShown, openCase, planShown, secondProcess, tryCreateSamples,
} from './support/invoke';
import { buildLargeJapaneseCase } from './support/large';
import { Page } from './support/page';

const IMPACT = 'Effect of the change on each test';
const DEMO = 'ECO-104';
const DEMO_KEY = `user:${ALICE}:case:${DEMO}`;
const F2 = { componentId: 'fixture', targetRevision: 'F2' };
const BULK = /\/issue\/bulk$/;

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');
const preview = async (input: object = F2): Promise<PreviewSuccess> => {
  const result = await callAction(ALICE, input);
  if (result.status !== 'ok') throw new Error(`${result.status}: ${result.verdictSummary}`);
  return result;
};
const reasonOf = async (testId: string, input: object = F2): Promise<string> =>
  (await preview(input)).tests.find((test) => test.testId === testId)!.reasonCode;
const loadDemoPage = async (): Promise<Page> => {
  const page = await Page.open(ALICE);
  await page.click('Load Realistic Demo Scenario');
  return page;
};
/** Creates five work items in Jira and loses the answer, so that only the saved plan knows about them. */
const loseCreationAnswer = async (): Promise<string[]> => {
  forge.faults = [{ path: BULK, answer: 'network', afterEffect: true }];
  await tryCreateSamples(ALICE);
  forge.faults = [];
  return [...forge.issues.keys()];
};
const startedMinutesAgo = (minutes: number): void =>
  editStored(DEMO_KEY, (stored) => { stored.sampleOperation.startedAt = new Date(Date.now() - minutes * 60_000).toISOString(); });
const stopLooking = async (): Promise<any> => {
  const { version, sampleOperation } = await openCase(ALICE);
  return call(ALICE, 'dismissSampleOperation', { version, testIds: sampleOperation!.targets.map((target) => target.testId) });
};
const linkVisual = async (): Promise<string> => {
  const issue = forge.addIssue({ key: 'LAB-700' });
  await callOk(ALICE, 'loadDemo');
  await callOk(ALICE, 'linkIssue', { caseId: DEMO, testId: 'visual-inspection', issueKey: 'LAB-700' });
  return issue.id;
};

describe('P0-1: one rule for typed revisions', () => {
  it('"f1" and "f2" mean the same on the page, in saved results and in the action', async () => {
    const page = await loadDemoPage();
    await page.type('custom-revision', 'f1');
    await page.click('Try');
    expect(page.verdicts()).toEqual(['REUSABLE', 'REUSABLE', 'REUSABLE', 'REUSABLE']);
    expect((await preview({ ...F2, targetRevision: 'f1' })).counts).toMatchObject({ rerun: 0, reusable: 4 });

    const { case: saved } = await callOk(ALICE, 'recordEvidence', { caseId: DEMO, testId: 'bend-displacement', result: 'Pass', componentId: 'fixture', targetRevision: 'f2' });
    expect(saved.evidence.at(-1).snapshot).toContainEqual({ componentId: 'fixture', revision: 'F2' });
    expect(saved.components[0].candidateRevisions).toEqual(['F2']);
    expect((await preview({ ...F2, targetRevision: 'f2' })).counts.rerun).toBe(1);
  });

  it('asks which one is meant when candidates differ only in case', async () => {
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'saveComponent', { caseId: DEMO, id: 'fixture', name: 'Fixture', currentRevision: 'F1', candidateRevisions: ['ab', 'AB'] });
    const action = await callAction(ALICE, { componentId: 'fixture', targetRevision: 'Ab' });
    expect(action).toMatchObject({ status: 'needs_input', verdictSummary: '"Ab" matches several revisions of Fixture: "ab", "AB".' });
    const saved = await call(ALICE, 'recordEvidence', { caseId: DEMO, testId: 'bend-displacement', result: 'Pass', componentId: 'fixture', targetRevision: 'Ab' });
    expect(saved).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT', message: expect.stringContaining('ab, AB') } });
    expect((await preview({ componentId: 'fixture', targetRevision: 'AB' })).change.toRevision).toBe('AB');

    const page = await Page.open(ALICE);
    await page.type('custom-revision', 'Ab');
    await page.click('Try');
    expect(page.text()).toContain('"Ab" matches several revisions');
    expect(page.text()).toContain('Fixture stays at F1');
    await page.click('Use AB');
    expect(page.text()).toContain('Fixture: F1 -> AB');
    expect(page.text()).not.toContain('matches several revisions');
  });

  it('asks which component is meant when two names differ only in separators', async () => {
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'saveComponent', { caseId: DEMO, name: 'Electrical-Probe', currentRevision: 'P1' });
    const result = await callAction(ALICE, { componentId: 'electrical probe', targetRevision: 'P2' });
    expect(result).toMatchObject({ status: 'needs_input', options: { components: [{ componentId: 'probe' }, { componentId: 'electrical-probe' }] } });
  });

  it('accepts candidate revisions up to the 40 characters that results and the action accept', async () => {
    await callOk(ALICE, 'loadDemo');
    const save = (candidate: string): Promise<any> =>
      call(ALICE, 'saveComponent', { caseId: DEMO, id: 'fixture', name: 'Fixture', currentRevision: 'F1', candidateRevisions: [candidate] });
    expect(await save('x'.repeat(41))).toMatchObject({ ok: false, error: { message: expect.stringContaining('40 characters') } });
    expect(await save('x'.repeat(40))).toMatchObject({ ok: true });
    expect((await preview({ ...F2, targetRevision: 'x'.repeat(40) })).counts.rerun).toBe(2);
  });
});

describe('P0-2: a failed Jira check never restores a verdict', () => {
  it.each([
    ['a lost connection', 'network', 'unavailable'],
    ['missing authorization', 'notAuthorized', 'notAuthorized'],
    ['HTTP 401', 401, 'notAuthorized'],
    ['HTTP 403', 403, 'notAuthorized'],
    ['HTTP 500', 500, 'unavailable'],
    ['HTTP 429', 429, 'unavailable'],
  ] as const)('after access was lost, %s keeps the linked test Unknown', async (_name, answer, status) => {
    const id = await linkVisual();
    forge.issues.get(id)!.visibleTo = [BOB];
    expect(await reasonOf('visual-inspection')).toBe('SOURCE_UNREADABLE');
    expect((await preview()).jiraCheck).toEqual({ status: 'unreadable', unreadable: 1, unchecked: 0 });

    forge.faults = [{ path: /bulkfetch/, answer }];
    const result = await preview();
    expect(result.tests.find((test) => test.testId === 'visual-inspection')).toMatchObject({ verdict: 'Unknown', reasonCode: 'SOURCE_UNVERIFIED' });
    expect(result.jiraCheck).toEqual({ status, unreadable: 0, unchecked: 1 });
    expect(result.counts).toEqual({ total: 4, rerun: 2, reusable: 1, unknown: 1 });
    const view = await callOk(ALICE, 'open');
    expect(evaluateRetest(view.case, F2, view.jira).tests.map((test) => test.reasonCode)).toEqual(result.tests.map((test) => test.reasonCode));
  });

  it('shows the warning above the impact table, not only in the Jira tab', async () => {
    await linkVisual();
    forge.faults = [{ path: /bulkfetch/, answer: 'network' }];
    const page = await Page.open(ALICE);
    expect(page.verdicts()).toEqual(['REUSABLE', 'REUSABLE', 'REUSABLE', 'UNKNOWN']);
    const shown = page.text();
    expect(shown.indexOf('Jira could not be reached')).toBeGreaterThan(0);
    expect(shown.indexOf('Jira could not be reached')).toBeLessThan(shown.indexOf('Bend Displacement Test'));
    expect(shown).toContain('Not checked');
  });

  it('names the work items that Jira hides, above the table as well', async () => {
    const id = await linkVisual();
    forge.issues.get(id)!.visibleTo = [BOB];
    const shown = (await Page.open(ALICE)).text();
    expect(shown.indexOf('Jira did not return LAB-700')).toBeGreaterThan(0);
    expect(shown.indexOf('Jira did not return LAB-700')).toBeLessThan(shown.indexOf('Bend Displacement Test'));
  });

  it('lets Forge ask for access when the user starts a Jira action', async () => {
    await callOk(ALICE, 'loadDemo');
    forge.faults = [{ path: /project\/search/, answer: 'notAuthorized' }];
    await expect(call(ALICE, 'listProjects')).rejects.toMatchObject({ name: 'NEEDS_AUTHENTICATION_ERR' });
  });
});

describe('P0-3: a new component never inherits results', () => {
  const addCamera = async (name: string): Promise<any> =>
    (await callOk(ALICE, 'saveComponent', { caseId: DEMO, name, currentRevision: 'C1' })).case.components.at(-1);

  it.each(['Camera!', 'Camera'])('deleting Camera and adding "%s" leaves the test Unknown', async (name) => {
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'deleteComponent', { caseId: DEMO, id: 'camera' });
    expect(await reasonOf('visual-inspection')).toBe('MISSING_DEPENDENCY');
    expect((await addCamera(name)).id).toBe('camera-2');
    expect(await reasonOf('visual-inspection')).toBe('MISSING_DEPENDENCY');

    await callOk(ALICE, 'saveTest', { caseId: DEMO, id: 'visual-inspection', name: 'Visual Inspection', dependsOn: ['camera-2'], procedureRevision: 'v1' });
    expect(await reasonOf('visual-inspection')).toBe('DEPENDENCY_CHANGED');
  });

  it('remembers a deleted id even when no result or reference mentions it', async () => {
    await callOk(ALICE, 'loadDemo');
    expect((await addCamera('Spare')).id).toBe('spare');
    await callOk(ALICE, 'deleteComponent', { caseId: DEMO, id: 'spare' });
    expect((await addCamera('Spare')).id).toBe('spare-2');
    await callOk(ALICE, 'deleteComponent', { caseId: DEMO, id: 'spare-2' });
    expect((await addCamera('Spare')).id).toBe('spare-3');
  });

  it('avoids ids that only an unresolved reference uses', async () => {
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'saveTest', { caseId: DEMO, name: 'Leak Test', dependsOn: ['pump'], procedureRevision: 'v1' });
    expect((await addCamera('Pump')).id).toBe('pump-2');
  });
});

describe('P0-4: the note on screen is the note that is saved', () => {
  const noteOf = async (): Promise<string | undefined> => (await openCase(ALICE)).evidence.at(-1)!.note;

  it('a note saved with the table button does not reappear in the next result', async () => {
    const page = await loadDemoPage();
    await page.click('F1 -> F2');
    await page.type('evidence-note', '12.1 mm');
    await page.click('Record Pass under F2', page.row(IMPACT, 'Bend Displacement Test'));
    expect(await noteOf()).toBe('12.1 mm');
    expect(page.fieldValue('evidence-note')).toBe('');
    await page.click('Record New Fail');
    expect((await openCase(ALICE)).evidence.at(-1)).toMatchObject({ result: 'Fail', testId: 'bend-displacement' });
    expect(await noteOf()).toBeUndefined();
  });

  it('a note written for one test is not saved with another', async () => {
    const page = await loadDemoPage();
    await page.click('F1 -> F2');
    await page.type('evidence-note', 'bend value');
    await page.click('Record Pass under F2', page.row(IMPACT, 'Cyclic Fatigue Test'));
    expect((await openCase(ALICE)).evidence.at(-1)!.testId).toBe('cyclic-fatigue');
    expect(await noteOf()).toBeUndefined();
    expect(page.fieldValue('evidence-note')).toBe('');
  });

  it.each([
    ['another test', (page: Page) => page.click('Inspect', page.row(IMPACT, 'Cyclic Fatigue Test'))],
    ['another revision', (page: Page) => page.click('F1 (current)')],
    ['another component', (page: Page) => page.choose('change-component', { value: 'bend-rig' })],
  ])('choosing %s empties the field and the state', async (_name, move) => {
    const page = await loadDemoPage();
    await page.click('F1 -> F2');
    await page.type('evidence-note', 'old value');
    expect(page.fieldValue('evidence-note')).toBe('old value');
    await move(page);
    expect(page.fieldValue('evidence-note')).toBe('');
    await page.click('Record New Pass');
    expect(await noteOf()).toBeUndefined();
  });

  it('opening another case with the same test id empties it', async () => {
    const page = await loadDemoPage();
    const { case: other } = await callOk(ALICE, 'createCase', { title: 'Second bench' });
    editStored(`user:${ALICE}:case:${other.id}`, (stored) => {
      const demo = storedValue(DEMO_KEY);
      Object.assign(stored, { components: demo.components, tests: demo.tests, evidence: demo.evidence });
    });
    await page.click('Reset Demo');
    await page.type('evidence-note', 'first bench');
    await page.choose('case-picker', { value: other.id });
    expect(page.text()).toContain('Second bench');
    expect(page.fieldValue('evidence-note')).toBe('');
  });

  it('stays when saving fails, so it can be sent again', async () => {
    const page = await loadDemoPage();
    await page.click('F1 -> F2');
    await page.type('evidence-note', '9.1 mm');
    const { version } = await openCase(ALICE);
    await callOk(ALICE, 'recordEvidence', { caseId: DEMO, version, testId: 'electrical-continuity', result: 'Pass', ...F2 });
    await page.click('Record New Fail');
    expect(page.text()).toContain('changed in another tab');
    expect(page.fieldValue('evidence-note')).toBe('9.1 mm');
    await page.click('Record New Fail');
    expect(await noteOf()).toBe('9.1 mm');
    expect(page.fieldValue('evidence-note')).toBe('');
  });
});

describe('P0-5: simultaneous requests', () => {
  const result = (verdict: string, version: number): object => ({ caseId: DEMO, version, testId: 'bend-displacement', result: verdict, ...F2 });

  it.each(['one process', 'two processes'])('a Pass and a Fail from the same version cannot both win, in %s', async (where) => {
    const { case: { version } } = await callOk(ALICE, 'loadDemo');
    const other = where === 'one process' ? call : await secondProcess();
    const answers = await Promise.all([call(ALICE, 'recordEvidence', result('Pass', version)), other(ALICE, 'recordEvidence', result('Fail', version))]);
    expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
    expect(answers.find((answer) => !answer.ok)!.error!.code).toBe('CASE_CHANGED');
    expect((await openCase(ALICE)).evidence).toHaveLength(5);
  });

  it('keeps every result when edits carry no version', async () => {
    await callOk(ALICE, 'loadDemo');
    const other = await secondProcess();
    const { version: _, ...edit } = result('Pass', 0) as any;
    const answers = await Promise.all([call, other, call, other, call, other].map((send, index) => send(ALICE, 'recordEvidence', { ...edit, note: `run ${index}` })));
    expect(answers.every((answer) => answer.ok)).toBe(true);
    const { evidence } = await openCase(ALICE);
    expect(evidence.slice(4).map((record) => record.note).sort()).toEqual(['run 0', 'run 1', 'run 2', 'run 3', 'run 4', 'run 5']);
    expect(new Set(evidence.map((record) => record.id)).size).toBe(10);
  });

  it('lists both cases when two are created at once', async () => {
    const other = await secondProcess();
    await Promise.all([call(ALICE, 'createCase', { title: 'One' }), other(ALICE, 'createCase', { title: 'Two' })]);
    expect((await callOk(ALICE, 'open')).cases.map((entry: any) => entry.title).sort()).toEqual(['One', 'Two']);
  });

  it('finds the newest version even if the fast copy was never refreshed', async () => {
    const { case: { version } } = await callOk(ALICE, 'loadDemo');
    const before = forge.storage.get(DEMO_KEY)!;
    await callOk(ALICE, 'recordEvidence', result('Fail', version));
    forge.storage.set(DEMO_KEY, before);
    expect((await openCase(ALICE)).evidence).toHaveLength(5);
    expect(await call(ALICE, 'recordEvidence', result('Pass', version))).toMatchObject({ ok: false, error: { code: 'CASE_CHANGED' } });
  });

  it('a late writer cannot bring a deleted case back', async () => {
    const { case: record } = await callOk(ALICE, 'createCase', { title: 'Short lived' });
    const other = await secondProcess();
    await Promise.all([
      call(ALICE, 'deleteCase', { caseId: record.id }),
      other(ALICE, 'saveComponent', { caseId: record.id, name: 'Late', currentRevision: '1' }),
    ]);
    expect((await callOk(ALICE, 'open')).cases).toEqual([]);
    expect(storedValue(`user:${ALICE}:case:${record.id}`)).toBeNull();
    expect([...forge.storage.values()].join()).not.toMatch(/Short lived|Late/);
  });

  it.each(['one process', 'two processes'])('sample work items are created once, in %s, and all can be deleted', async (where) => {
    const { case: shown } = await callOk(ALICE, 'loadDemo');
    const other = where === 'one process' ? call : await secondProcess();
    const answers = await Promise.all([call, other].map((send) => send(ALICE, 'createSampleIssues', planShown(shown))));
    expect(answers.map((answer) => answer.error?.code).sort()).toEqual(['CASE_CHANGED', undefined]);
    expect(forge.issues.size).toBe(5);
    expect((await openCase(ALICE)).createdIssues).toHaveLength(5);
    await deleteSamples(ALICE);
    expect(forge.issues.size).toBe(0);
  });

  it.each([
    ['as a label', ['description', 'labels']],
    ['in the summary', ['description']],
  ])('recovers work items after a lost answer, with the marker %s', async (_name, optionalFields) => {
    forge.optionalFields = optionalFields;
    await callOk(ALICE, 'loadDemo');
    forge.faults = [{ path: BULK, answer: 'network', afterEffect: true }];
    expect(await tryCreateSamples(ALICE)).toMatchObject({ ok: false, error: { code: 'JIRA_OUTCOME_UNKNOWN' } });
    forge.faults = [];
    expect((await openCase(ALICE)).sampleOperation!.targets).toHaveLength(5);

    expect((await createSamples(ALICE)).message).toContain('has not finished');
    expect(forge.issues.size).toBe(5);
    expect(await call(ALICE, 'deleteCase', { caseId: DEMO })).toMatchObject({ ok: false, error: { code: 'CLEANUP_REQUIRED' } });

    const { case: record, message } = await callOk(ALICE, 'reconcileSampleIssues');
    expect(message).toContain('Found 5 work items.');
    expect(record.sampleOperation).toBeUndefined();
    expect(record.changeIssue.key).toBe('LAB-1');
    expect(record.tests.map((test: any) => test.issue.key)).toEqual(['LAB-2', 'LAB-3', 'LAB-4', 'LAB-5']);
    await deleteSamples(ALICE);
    expect(forge.issues.size).toBe(0);
  });

  it.each([
    ['as a label', ['description', 'labels']],
    ['in the summary', ['description']],
  ])('never adopts or deletes a work item that only copies the marker %s', async (_name, optionalFields) => {
    forge.optionalFields = optionalFields;
    await callOk(ALICE, 'loadDemo');
    forge.faults = [{ path: BULK, answer: 'network', afterEffect: true }];
    await tryCreateSamples(ALICE);
    forge.faults = [];
    const [, original] = [...forge.issues.values()];
    const { key: _key, id: _id, ...copy } = original!;
    forge.issues.delete(original!.id);
    const lookalikes = [
      forge.addIssue({ ...copy, key: 'LAB-901', creator: BOB }),
      forge.addIssue({ ...copy, key: 'LAB-902', created: '2026-01-01T00:00:00.000Z' }),
      forge.addIssue({ ...copy, key: 'LAB-904', created: new Date(Date.now() + 600_000).toISOString() }),
      forge.addIssue({ ...copy, key: 'LAB-903', summary: `CLONE - ${copy.summary}` }),
    ];
    const { case: record } = await callOk(ALICE, 'reconcileSampleIssues');
    expect(record.createdIssues.map((issue: any) => issue.key)).toEqual(['LAB-1', 'LAB-3', 'LAB-4', 'LAB-5']);
    expect(record.sampleOperation.targets.map((target: any) => target.number)).toEqual([2]);
    await deleteSamples(ALICE);
    expect([...forge.issues.values()]).toEqual(lookalikes);
  });

  it('takes neither of two work items that fit equally well, and names them', async () => {
    await callOk(ALICE, 'loadDemo');
    forge.faults = [{ path: BULK, answer: 'network', afterEffect: true }];
    await tryCreateSamples(ALICE);
    forge.faults = [];
    const [, original] = [...forge.issues.values()];
    const { id: _id, ...copy } = original!;
    const twin = forge.addIssue({ ...copy, key: 'LAB-901' });
    const { case: record, message, needsAttention } = await callOk(ALICE, 'reconcileSampleIssues');
    expect(record.createdIssues.map((issue: any) => issue.key)).toEqual(['LAB-1', 'LAB-3', 'LAB-4', 'LAB-5']);
    expect(message).toContain('LAB-2 and LAB-901 look the same, so this app does not track them.');
    expect(needsAttention).toBe(true);
    await deleteSamples(ALICE);
    expect([...forge.issues.keys()]).toEqual([original!.id, twin.id]);
  });

  it('recovers them after the result could not be saved', async () => {
    await callOk(ALICE, 'loadDemo');
    // The case is at version 1, the plan takes version 2, and the result would be version 3.
    const set = forge.storage.set.bind(forge.storage);
    const broken = vi.spyOn(forge.storage, 'set').mockImplementation((key, value) => {
      if (key === `${DEMO_KEY}:v:3`) throw new Error('storage unavailable');
      return set(key, value);
    });
    expect(await tryCreateSamples(ALICE)).toMatchObject({ ok: false, error: { code: 'UNEXPECTED' } });
    broken.mockRestore();
    expect(forge.issues.size).toBe(5);
    expect((await callOk(ALICE, 'reconcileSampleIssues')).case.createdIssues).toHaveLength(5);
  });

  it('waits for the search index before it allows a second attempt', async () => {
    await callOk(ALICE, 'loadDemo');
    forge.faults = [{ path: BULK, answer: 502, afterEffect: true }];
    await tryCreateSamples(ALICE);
    forge.faults = [];
    for (const id of forge.issues.keys()) forge.unindexed.add(id);
    const early = await callOk(ALICE, 'reconcileSampleIssues');
    expect(early.message).toContain('Found 0 work items. 5 not confirmed yet.');
    expect(early.case.sampleOperation).toBeDefined();
    forge.unindexed.clear();
    expect((await callOk(ALICE, 'reconcileSampleIssues')).case.createdIssues).toHaveLength(5);
  });

  it('clears the way when Jira created nothing and the user says so', async () => {
    await callOk(ALICE, 'loadDemo');
    forge.faults = [{ path: BULK, answer: 'network' }];
    await tryCreateSamples(ALICE);
    forge.faults = [];
    expect(await stopLooking()).toMatchObject({ ok: false, error: { message: expect.stringContaining('may still be creating them') } });
    startedMinutesAgo(3);
    expect((await stopLooking()).data.message).toBe('Stopped looking for 5 work items. Nothing was changed in Jira.');
    expect((await createSamples(ALICE)).case.createdIssues).toHaveLength(5);
  });

  it('tracks what exists when Jira rejects one of the five', async () => {
    await callOk(ALICE, 'loadDemo');
    forge.rejectSummary = /Cyclic Fatigue/;
    const { message, needsAttention, case: record } = await createSamples(ALICE);
    expect(message).toContain('Created 4 work items. 1 of 5 are missing. Jira rejected some: Simulated rejection.');
    expect(needsAttention).toBe(true);
    expect(record.tests.map((test: any) => test.issue?.key)).toEqual(['LAB-2', undefined, 'LAB-3', 'LAB-4']);
  });

  it('drops the plan at once when Jira refuses the request', async () => {
    await callOk(ALICE, 'loadDemo');
    forge.faults = [{ path: BULK, answer: 400 }];
    expect(await tryCreateSamples(ALICE)).toMatchObject({ ok: false, error: { code: 'JIRA_UNAVAILABLE' } });
    expect((await openCase(ALICE)).sampleOperation).toBeUndefined();
  });

  it('offers the recovery on the page', async () => {
    const page = await loadDemoPage();
    forge.faults = [{ path: BULK, answer: 'network', afterEffect: true }];
    await page.click('Create sample Jira work items...');
    await page.choose('sample-project', { value: '20001' });
    await page.click('Create');
    expect(page.text()).toContain('Creating sample work items did not finish');
    forge.faults = [];
    await page.click('Check what was created');
    expect(page.text()).toContain('5 work items on the cleanup list');
  });
});

describe('P0-6: a 404 is not proof of deletion', () => {
  it('counts it separately, keeps it on the list, and deletes it once it is visible again', async () => {
    await callOk(ALICE, 'loadDemo');
    const { case: created } = await createSamples(ALICE);
    const hidden = forge.issues.get(created.createdIssues[2].id)!;
    hidden.visibleTo = [BOB];

    const first = await deleteSamples(ALICE);
    expect(first.message).toContain('Deleted 4. Unverified (404 or not visible) 1: LAB-3.');
    expect([...forge.issues.keys()]).toEqual([hidden.id]);
    expect(first.case.createdIssues).toEqual([{ id: hidden.id, key: 'LAB-3', unverified: true }]);
    expect(await reasonOf('cyclic-fatigue')).toBe('SOURCE_UNREADABLE');
    expect(await call(ALICE, 'deleteCase', { caseId: DEMO })).toMatchObject({ ok: false, error: { code: 'CLEANUP_REQUIRED' } });

    delete hidden.visibleTo;
    expect((await deleteSamples(ALICE)).message).toBe('Deleted 1.');
    expect(forge.issues.size).toBe(0);
    expect((await openCase(ALICE)).createdIssues).toEqual([]);
  });

  it('stops tracking only after the user dismisses it on the page', async () => {
    await callOk(ALICE, 'loadDemo');
    const { case: created } = await createSamples(ALICE);
    forge.issues.get(created.createdIssues[2].id)!.visibleTo = [BOB];
    const page = await Page.open(ALICE);
    await page.click('Delete sample Jira work items');
    expect(page.text()).toContain('Deleted 4. Unverified (404 or not visible) 1: LAB-3.');
    expect(page.text()).toContain('Unverified (404 or not visible): 1');
    const appearances = page.all('SectionMessage').filter((node) => page.text(node).startsWith('Deleted 4')).map((node) => node.props.appearance);
    expect(appearances).toEqual(['warning']);
    await page.click('Try deleting again');
    expect(page.text()).toContain('Deleted 0. Unverified (404 or not visible) 1: LAB-3.');
    await page.click('Dismiss 1 unverified');
    expect(page.text()).toContain('Stopped tracking LAB-3. Nothing was changed in Jira.');
    const record = await openCase(ALICE);
    expect(record.createdIssues).toEqual([]);
    expect(record.tests.every((test) => test.issue === undefined)).toBe(true);
  });

  it('dismisses nothing that Jira has not answered with 404', async () => {
    await callOk(ALICE, 'loadDemo');
    const { case: created } = await createSamples(ALICE);
    const issueIds = created.createdIssues.map((issue: any) => issue.id);
    expect(await call(ALICE, 'dismissUnverifiedIssues', { caseId: DEMO, issueIds })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect((await openCase(ALICE)).createdIssues).toHaveLength(5);
  });

  it('keeps everything when Jira cannot be reached', async () => {
    await callOk(ALICE, 'loadDemo');
    await createSamples(ALICE);
    forge.faults = [{ path: /\/issue\/\d+$/, method: 'DELETE', answer: 'network' }];
    const { case: record, message } = await deleteSamples(ALICE);
    expect(message).toContain('Deleted 0. Jira gave no clear answer');
    expect(record.createdIssues).toHaveLength(5);
  });
});

describe('P1-1: details and tool output follow the verdicts', () => {
  const output = (page: Page): string[] => page.all('CodeBlock').map((node) => node.props.text).filter((text) => text.startsWith('{'));
  const detail = (page: Page): string => page.all('Heading').filter((node) => node.props.as === 'h3').map((node) => page.text(node)).find((text) => / (Test|Inspection)/.test(text))!;

  it('removes the tool output once the case changes', async () => {
    const page = await loadDemoPage();
    await page.click('F1 -> F2');
    await page.click('Run preview-retest');
    expect(JSON.parse(output(page)[0]!).counts.rerun).toBe(2);
    await page.click('Record Pass under F2', page.row(IMPACT, 'Bend Displacement Test'));
    expect(output(page)).toEqual([]);
    expect(page.text()).toContain('the earlier output was removed. Run it again.');
    await page.click('Run preview-retest');
    expect(JSON.parse(output(page)[0]!).counts.rerun).toBe(1);
  });

  it('moves the details to the first rerun when the change is switched', async () => {
    const page = await loadDemoPage();
    await page.click('F1 -> F2');
    expect(detail(page)).toBe('Bend Displacement Test');
    await page.click('Inspect', page.row(IMPACT, 'Electrical Continuity Test'));
    expect(detail(page)).toBe('Electrical Continuity Test');
    await page.choose('change-component', { value: 'camera' });
    await page.click('C1 -> C2');
    expect(detail(page)).toBe('Visual Inspection');
  });

  it('prefers a rerun over an Unknown, an Unknown over a Reusable, and else takes the first row', async () => {
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'saveTest', { caseId: DEMO, id: 'bend-displacement', name: 'Bend Displacement Test', dependsOn: [], procedureRevision: 'v1' });
    const page = await Page.open(ALICE);
    expect(page.verdicts()).toEqual(['UNKNOWN', 'REUSABLE', 'REUSABLE', 'REUSABLE']);
    await page.choose('change-component', { value: 'camera' });
    expect(detail(page)).toBe('Bend Displacement Test');
    await page.click('C1 -> C2');
    expect(page.verdicts()).toEqual(['UNKNOWN', 'REUSABLE', 'REUSABLE', 'RERUN']);
    expect(detail(page)).toBe('Visual Inspection');
    await page.click('Reset Demo');
    expect(detail(page)).toBe('Bend Displacement Test');
  });

  it('gives neither column a minimum width that could cut it off', async () => {
    const page = await loadDemoPage();
    const columns = page.all('Box').map((node) => JSON.stringify(node.props.xcss ?? {})).filter((style) => /680px|340px/.test(style));
    expect(columns).toHaveLength(2);
    for (const style of columns) {
      expect(style).toContain('100%');
      expect(style).not.toContain('minWidth');
    }
  });
});

describe('P1-2: sample work items are announced and change nothing else', () => {
  it('shows the real number and names, and keeps a link the user made', async () => {
    const id = await linkVisual();
    const page = await Page.open(ALICE);
    expect(page.text()).toContain('Creates 4 work items:');
    expect(page.text()).toContain('Test: Bend Displacement Test');
    expect(page.text()).not.toContain('Test: Visual Inspection');
    await page.click('Create sample Jira work items...');
    expect(page.text()).toContain('Create 4 work items in');
    await page.choose('sample-project', { value: '20001' });
    await page.click('Create');
    expect(page.text()).toContain('Created 4 work items.');
    const record = await openCase(ALICE);
    expect(record.tests.at(-1)!.issue).toEqual({ id, key: 'LAB-700' });
    expect(record.createdIssues.map((issue) => issue.id)).not.toContain(id);
  });

  it('adds no Jira link to a change the user linked', async () => {
    const own = forge.addIssue({ key: 'LAB-800' });
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'linkIssue', { caseId: DEMO, issueKey: 'LAB-800' });
    const { message, case: record } = await createSamples(ALICE);
    expect(message).toContain('Created 4 work items. Not all Jira links were added: The change is LAB-800');
    expect(record.changeIssue).toEqual({ id: own.id, key: 'LAB-800' });
    expect(forge.requests.some((request) => request.path.endsWith('/issueLink'))).toBe(false);
  });

  it('stops before any Jira call above 50', async () => {
    await callOk(ALICE, 'loadDemo');
    const addTests = (count: number): void =>
      editStored(DEMO_KEY, (stored) => {
        while (stored.tests.length < count) stored.tests.push({ ...stored.tests[0], id: `extra-${stored.tests.length}`, name: `Extra ${stored.tests.length}` });
      });
    addTests(50);
    const before = forge.requests.length;
    expect(await tryCreateSamples(ALICE)).toMatchObject({
      ok: false, error: { code: 'INVALID_INPUT', message: expect.stringContaining('would create 51 work items') },
    });
    expect(forge.requests).toHaveLength(before);
    expect((await openCase(ALICE)).sampleOperation).toBeUndefined();
    const page = await Page.open(ALICE);
    expect(page.text()).toContain('51 work items would be needed, and Jira accepts 50 at once');
    expect(() => page.button('Create sample Jira work items...')).toThrow();

    await callOk(ALICE, 'resetDemo');
    addTests(49);
    expect((await createSamples(ALICE)).case.createdIssues).toHaveLength(50);
  });

  it('uses no other link type when Blocks is missing', async () => {
    forge.linkTypes = [{ id: '1', name: 'Relates', outward: 'relates to' }, { id: '3', name: 'Duplicate', outward: 'duplicates' }];
    await callOk(ALICE, 'loadDemo');
    expect((await createSamples(ALICE)).message).toBe('Created 5 work items. Not all Jira links were added: This site has no "Blocks" link type, and no other type was used instead.');
    expect(forge.requests.some((request) => request.path.endsWith('/issueLink'))).toBe(false);
  });
});

describe('P1-3: every answer of the action fits the limit', () => {
  it('holds for each guidance branch with 40 components of 20 Japanese revisions', async () => {
    const record = await buildLargeJapaneseCase();
    expect(record.components).toHaveLength(40);
    expect(record.components.every((component) => component.candidateRevisions.length === 20)).toBe(true);
    const long = '長い入力'.repeat(30_000);
    const { id } = record.components[0]!;
    const branches: Record<string, object> = {
      'no component': {},
      'unknown component': { componentId: 'gripper', targetRevision: 'G2' },
      'long component': { componentId: long, targetRevision: 'G2' },
      'long case id': { caseId: long },
      'no revision': { componentId: id },
      'long revision': { componentId: id, targetRevision: long },
    };
    const measured: Record<string, number> = { 'components as stored': bytes(record.components) };
    for (const [name, input] of Object.entries(branches)) {
      const answer = await callAction(ALICE, input);
      expect(answer.status, name).toBe('needs_input');
      measured[name] = bytes(answer);
      expect(measured[name], name).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    }
    const listed = await callAction(ALICE, {});
    expect(listed).toMatchObject({ options: { truncated: true } });
    expect(listed.notes.join(' ')).toContain('The list is shortened');
    measured['page state from the resolver'] = bytes(await call(ALICE, 'open'));
    if (process.env.MEASURE) console.log(measured);
  });

  it('holds when candidates are ambiguous, storage is empty or the account is missing', async () => {
    expect(bytes(await callAction(ALICE, { caseId: 'x'.repeat(100_000) }))).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    expect(bytes(await callAction(undefined, {}))).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    const { case: record } = await callOk(ALICE, 'createCase', { title: 'Case variants' });
    const variants = Array.from({ length: 20 }, (_, bits) => [...'abcdefgh'.repeat(5)].map((letter, position) => ((bits >> position % 5) & 1 ? letter.toUpperCase() : letter)).join(''));
    await callOk(ALICE, 'saveComponent', { caseId: record.id, name: 'Rig', currentRevision: '1', candidateRevisions: variants });
    const answer = await callAction(ALICE, { componentId: 'rig', targetRevision: 'ABCDEFGH'.repeat(5) });
    expect(answer.verdictSummary).toContain('matches several revisions');
    expect(bytes(answer)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
  });

  it('lists everything and sets no flag when it fits', async () => {
    await callOk(ALICE, 'loadDemo');
    const answer = await callAction(ALICE, {});
    expect(answer).toMatchObject({ options: { components: [{ candidateRevisions: ['F2'] }, {}, {}, {}] } });
    expect(JSON.stringify(answer)).not.toContain('truncated');
  });

  it('keeps the page state below its measured bound for the fullest case that can be stored', async () => {
    const record = await buildLargeJapaneseCase();
    const key = `user:${ALICE}:case:${record.id}`;
    editStored(key, (stored) => {
      for (let number = 1; number <= 100; number += 1) {
        const issue = forge.addIssue({ key: `LAB-${9000 + number}`, summary: '要約'.repeat(127) });
        stored.tests.push({ id: `t${number}`, name: `${'試験'.repeat(38)}${number}`, dependsOn: [stored.components[0].id], procedureRevision: 'v1', acceptedProcedureRevisions: [], issue: { id: issue.id, key: issue.key } });
      }
      for (let sequence = 1; bytes(stored) < 199_000; sequence += 1) {
        stored.evidence.push({ id: `EV-${sequence}`, testId: 't1', result: 'Pass', snapshot: [], procedureRevision: 'v1', recordedAt: '2026-12-01T00:00:00.000Z', sequence, note: '測定値'.repeat(100) });
      }
    });
    const size = bytes(await call(ALICE, 'open'));
    if (process.env.MEASURE) console.log({ 'stored case': bytes(storedValue(key)), 'fullest page state': size });
    expect(size).toBeLessThan(300_000);
  });
});

describe('P1-4: the judge steps can be repeated', () => {
  it('reset returns to four passes without links, also after the work items are gone', async () => {
    await callOk(ALICE, 'loadDemo');
    const { case: created } = await createSamples(ALICE);
    forge.issues.delete(created.createdIssues[1].id);
    expect(await reasonOf('bend-displacement')).toBe('SOURCE_UNREADABLE');
    const { case: reset } = await callOk(ALICE, 'resetDemo');
    expect(reset.changeIssue).toBeUndefined();
    expect(reset.tests.every((test: any) => test.issue === undefined)).toBe(true);
    expect((await preview()).counts).toEqual({ total: 4, rerun: 2, reusable: 2, unknown: 0 });

    expect(reset.createdIssues).toHaveLength(5);
    expect((await deleteSamples(ALICE)).message).toContain('Deleted 4. Unverified (404 or not visible) 1');
    expect(forge.issues.size).toBe(0);
  });

  it('JUDGES.md works from top to bottom on one site', async () => {
    const page = await loadDemoPage();
    const rerun = (): number => page.verdicts().filter((verdict) => verdict === 'RERUN').length;
    const change = async (component: string, label: string): Promise<void> => {
      await page.choose('change-component', { value: component });
      await page.click(label);
    };
    // Part 1
    expect(page.verdicts()).toEqual(['REUSABLE', 'REUSABLE', 'REUSABLE', 'REUSABLE']);
    await page.click('F1 -> F2');
    expect(rerun()).toBe(2);
    await page.click('Record Pass under F2', page.row(IMPACT, 'Bend Displacement Test'));
    expect(rerun()).toBe(1);
    await change('camera', 'C1 -> C2');
    expect(page.verdicts()).toEqual(['REUSABLE', 'REUSABLE', 'REUSABLE', 'RERUN']);

    await page.click('Reset Demo');
    await page.click('F1 -> F2');
    await page.click('Record New Pass');
    await page.click('Record New Fail');
    expect(page.text()).toContain('LATEST_FAILED');

    await page.click('Reset Demo');
    await page.click('Delete', page.row('Components', 'Camera'));
    await page.click('Delete', page.all('Modal')[0]);
    await page.click('Add component');
    await page.type('component-name', 'Camera');
    await page.type('component-revision', 'C1');
    await page.click('Save');
    expect(page.row(IMPACT, 'Visual Inspection')).toSatisfy((row) => page.text(row as any).includes('MISSING_DEPENDENCY'));

    // Part 2
    await page.click('Reset Demo');
    await change('fixture', 'F1 -> F2');
    await page.click('Ask Rovo');
    expect(page.rovoCalls.at(-1).prompt).toContain('if Fixture changes to F2');

    // Part 3
    await page.click('Reset Demo');
    await change('fixture', 'F1 -> F2');
    expect(page.text()).toContain('Creates 5 work items:');
    await page.click('Create sample Jira work items...');
    await page.choose('sample-project', { value: '20001' });
    await page.click('Create');
    expect(page.text()).toContain('Rerun 2, reusable 2, unknown 0.');
    await page.click('Post comment to LAB-1');
    expect(page.text()).toContain('Posted comment 50001 to LAB-1');
    [...forge.issues.values()][2]!.status = 'Done';
    forge.issues.delete([...forge.issues.keys()][1]!);
    const reloaded = await Page.open(ALICE);
    await reloaded.click('F1 -> F2');
    expect(reloaded.verdicts()).toEqual(['UNKNOWN', 'RERUN', 'REUSABLE', 'REUSABLE']);
    await reloaded.click('Delete sample Jira work items');
    expect(reloaded.text()).toContain('Deleted 4. Unverified (404 or not visible) 1');
    await reloaded.click('Dismiss 1 unverified');
    expect((await openCase(ALICE)).createdIssues).toEqual([]);
    expect(forge.issues.size).toBe(0);
    expect(forge.comments).toEqual([]);
    await reloaded.click('Reset Demo');
    expect(reloaded.verdicts()).toEqual(['REUSABLE', 'REUSABLE', 'REUSABLE', 'REUSABLE']);
  });

  it('after a reset, Ask Rovo needs Fixture F2 to be chosen again', async () => {
    const page = await loadDemoPage();
    await page.click('F1 -> F2');
    await page.click('Reset Demo');
    await page.choose('change-component', { value: 'fixture' });
    await page.click('F1 -> F2');
    await page.click('Ask Rovo');
    expect(page.rovoCalls.at(-1).prompt).toContain('if Fixture changes to F2');
  });
});

describe('P1-5: related work items survive a failing detail lookup', () => {
  it.each(['network', 500, 403] as const)('reads the Jira links when bulkfetch fails with %s', async (answer) => {
    await callOk(ALICE, 'loadDemo');
    await createSamples(ALICE);
    forge.faults = [{ path: /bulkfetch/, answer }];
    const result = await callOk(ALICE, 'findRelated', { caseId: DEMO });
    expect(result.issues.map((issue: any) => issue.key)).toEqual(['LAB-2', 'LAB-3', 'LAB-4', 'LAB-5']);
  });
});

describe('b676975-1: the page follows a revision that an edit respelled', () => {
  const saveFixture = (candidateRevisions: string[]): Promise<any> =>
    callOk(ALICE, 'saveComponent', { caseId: DEMO, id: 'fixture', name: 'Fixture', currentRevision: 'F1', candidateRevisions });

  it('shows the new Fail after F2 became f2', async () => {
    const page = await loadDemoPage();
    await page.click('F1 -> F2');
    await page.click('Record Pass under F2', page.row(IMPACT, 'Bend Displacement Test'));
    await page.click('Edit', page.row('Components', 'Fixture'));
    await page.type('component-candidates', 'f2');
    await page.click('Save');
    expect(page.text()).toContain('Fixture: F1 -> f2');
    expect(() => page.button('F1 -> F2')).toThrow();

    await page.click('Inspect', page.row(IMPACT, 'Bend Displacement Test'));
    await page.click('Record New Fail');
    expect(storedValue(DEMO_KEY).evidence.at(-1).snapshot).toContainEqual({ componentId: 'fixture', revision: 'f2' });
    expect(await reasonOf('bend-displacement', { componentId: 'fixture', targetRevision: 'F2' })).toBe('LATEST_FAILED');
    expect(page.table(IMPACT).find((row) => row.test!.startsWith('Bend Displacement'))!.verdict).toBe('RERUN');
  });

  it('shows no verdicts and records nothing while the selected revision is ambiguous', async () => {
    const page = await loadDemoPage();
    await page.type('custom-revision', 'Ab');
    await page.click('Try');
    expect(page.text()).toContain('Fixture: F1 -> Ab');
    await saveFixture(['ab', 'AB']);
    await page.click('Record New Pass');
    expect(page.text()).toContain('changed in another tab');
    expect(page.text()).toContain('"Ab" matches several revisions');
    expect(() => page.table(IMPACT)).toThrow();
    expect(page.all('Button').filter((node) => page.text(node).startsWith('Record'))).toEqual([]);
    expect((await openCase(ALICE)).evidence).toHaveLength(4);
    await page.click('Use AB');
    expect(page.text()).toContain('Fixture: F1 -> AB');
    await page.click('Record New Pass');
    expect((await openCase(ALICE)).evidence.at(-1)!.snapshot).toContainEqual({ componentId: 'fixture', revision: 'AB' });
  });
});

describe('b676975-2: a late write of the main key cannot bring an old version back', () => {
  const record = (send: typeof call, result: string): Promise<any> =>
    send(ALICE, 'recordEvidence', { caseId: DEMO, testId: 'bend-displacement', result, ...F2 });

  it.each([11, 40])('keeps the newest Fail when the writer of version 2 finishes after %i more versions', async (later) => {
    await callOk(ALICE, 'loadDemo');
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let reached = (): void => undefined;
    const waiting = new Promise<void>((resolve) => { reached = resolve; });
    forge.beforeSet = (key, value) => {
      if (key !== DEMO_KEY || value.version !== 2) return undefined;
      reached();
      return held;
    };
    const slow = record(call, 'Pass');
    await waiting;
    const other = await secondProcess();
    for (let count = 1; count < later; count += 1) expect((await record(other, 'Pass')).ok).toBe(true);
    expect((await record(other, 'Fail')).ok).toBe(true);
    const newest = later + 2;

    // The moment the old write lands, before its writer can look again.
    const stale = JSON.stringify({ version: 2, value: JSON.parse(forge.storage.get(`${DEMO_KEY}:v:1`)!).value, writer: 'slow' });
    const main = forge.storage.get(DEMO_KEY)!;
    forge.storage.set(DEMO_KEY, stale);
    expect((await openCase(ALICE)).version).toBe(newest);
    expect(await reasonOf('bend-displacement')).toBe('LATEST_FAILED');
    forge.storage.set(DEMO_KEY, main);

    release();
    expect((await slow).ok).toBe(true);
    expect(JSON.parse(forge.storage.get(DEMO_KEY)!).version).toBe(newest);
    expect((await openCase(ALICE)).evidence).toHaveLength(4 + 1 + later);
    expect(await reasonOf('bend-displacement')).toBe('LATEST_FAILED');
  });

  it('keeps every version key claimed, but only the newest ten with content', async () => {
    await callOk(ALICE, 'loadDemo');
    for (let count = 0; count < 14; count += 1) await record(call, 'Pass');
    const versions = Array.from({ length: 15 }, (_, index) => JSON.parse(forge.storage.get(`${DEMO_KEY}:v:${index + 1}`)!));
    expect(versions.map((stored) => stored.value === null)).toEqual(versions.map((_, index) => index < 5));
  });
});

describe('b676975-3: recovery keeps targets with the same name apart', () => {
  const withSameNames = async (): Promise<void> => {
    await callOk(ALICE, 'loadDemo');
    editStored(DEMO_KEY, (stored) => { stored.tests[0].name = stored.title; stored.tests[1].name = stored.title; });
  };

  it.each([
    ['as labels', ['description', 'labels']],
    ['in the summary', ['description']],
  ])('gives every target its own work item, with the numbers %s', async (_name, optionalFields) => {
    forge.optionalFields = optionalFields;
    await withSameNames();
    const ids = await loseCreationAnswer();
    const { case: record } = await callOk(ALICE, 'reconcileSampleIssues');
    expect([record.changeIssue.id, ...record.tests.map((test: any) => test.issue.id)]).toEqual(ids);
    expect(record.createdIssues.map((issue: any) => issue.id)).toEqual(ids);
  });

  it('does not use the work item of one target for another that is missing', async () => {
    await withSameNames();
    const ids = await loseCreationAnswer();
    forge.unindexed.add(ids[0]!);
    const { case: record } = await callOk(ALICE, 'reconcileSampleIssues');
    expect(record.changeIssue).toBeUndefined();
    expect(record.tests.map((test: any) => test.issue.id)).toEqual(ids.slice(1));
    expect(record.sampleOperation.targets.map((target: any) => target.testId)).toEqual([null]);
  });

  it('leaves out a work item that carries the numbers of two targets', async () => {
    forge.optionalFields = ['labels'];
    await withSameNames();
    const ids = await loseCreationAnswer();
    const mixed = forge.issues.get(ids[1]!)!;
    mixed.labels!.push(forge.issues.get(ids[0]!)!.labels![1]!);
    const { case: record } = await callOk(ALICE, 'reconcileSampleIssues');
    expect(record.createdIssues.map((issue: any) => issue.id)).toEqual(ids.filter((id) => id !== mixed.id));
    await deleteSamples(ALICE);
    expect([...forge.issues.values()]).toEqual([mixed]);
  });

  it('asks Jira again when the answer does not account for every target', async () => {
    await callOk(ALICE, 'loadDemo');
    forge.dropFromAnswer = 1;
    expect(await tryCreateSamples(ALICE)).toMatchObject({ ok: false, error: { code: 'JIRA_OUTCOME_UNKNOWN' } });
    expect((await callOk(ALICE, 'reconcileSampleIssues')).case.createdIssues).toHaveLength(5);
  });
});

describe('b676975-4: recovery stays open until everything is confirmed', () => {
  it('still finds the fifth work item long after the first check', async () => {
    await callOk(ALICE, 'loadDemo');
    const ids = await loseCreationAnswer();
    startedMinutesAgo(3);
    for (const issue of forge.issues.values()) issue.created = new Date(Date.now() - 180_000).toISOString();
    forge.unindexed.add(ids[4]!);
    const first = await callOk(ALICE, 'reconcileSampleIssues');
    expect(first).toMatchObject({ needsAttention: true, message: expect.stringContaining('Found 4 work items. 1 not confirmed yet.') });
    expect(first.case.sampleOperation.targets).toHaveLength(1);
    expect((await createSamples(ALICE)).message).toContain('has not finished');

    startedMinutesAgo(3);
    forge.unindexed.clear();
    const second = await callOk(ALICE, 'reconcileSampleIssues');
    expect(second).toMatchObject({ needsAttention: false, message: 'Found 1 work item.' });
    expect(second.case.sampleOperation).toBeUndefined();
    await deleteSamples(ALICE);
    expect(forge.issues.size).toBe(0);
  });

  it('adds each Jira link once, also when the change is found last', async () => {
    await callOk(ALICE, 'loadDemo');
    const ids = await loseCreationAnswer();
    forge.unindexed.add(ids[0]!).add(ids[2]!);
    expect((await callOk(ALICE, 'reconcileSampleIssues')).message).toContain('The change has no work item yet.');
    forge.unindexed.delete(ids[0]!);
    await callOk(ALICE, 'reconcileSampleIssues');
    forge.unindexed.clear();
    await callOk(ALICE, 'reconcileSampleIssues');
    expect(ids.slice(1).map((id) => forge.issues.get(id)!.blocks)).toEqual([[ids[0]], [ids[0]], [ids[0]], [ids[0]]]);
  });

  it('ends on the page only when the user stops looking', async () => {
    const page = await loadDemoPage();
    const ids = await loseCreationAnswer();
    startedMinutesAgo(3);
    for (const issue of forge.issues.values()) issue.created = new Date(Date.now() - 180_000).toISOString();
    forge.unindexed.add(ids[4]!);
    await page.click('Reset Demo');
    await page.click('Check what was created');
    await page.click('Check what was created');
    expect(page.text()).toContain('Not confirmed: Visual Inspection.');
    expect(page.text()).toContain('4 work items on the cleanup list');
    await page.click('Stop looking for 1');
    expect(page.text()).toContain('Stopped looking for 1 work item. Nothing was changed in Jira.');
    expect(page.text()).not.toContain('did not finish');
    expect((await openCase(ALICE)).createdIssues).toHaveLength(4);
  });
});

describe('b676975-5: an old tab creates and deletes nothing it does not show', () => {
  const jiraWrites = (): number => forge.requests.filter(({ method, path }) => method === 'DELETE' || BULK.test(path)).length;
  const refusal = { ok: false, error: { code: 'CASE_CHANGED', message: expect.stringContaining('updated in another tab') } };

  it('does not delete work items that were created after the tab was loaded', async () => {
    await callOk(ALICE, 'loadDemo');
    const page = await Page.open(ALICE);
    await createSamples(ALICE);
    await page.click('Reset Demo');
    expect(page.text()).toContain('LAB-1, LAB-2, LAB-3, LAB-4, LAB-5');
    await deleteSamples(ALICE);
    await createSamples(ALICE);
    const before = jiraWrites();
    await page.click('Delete sample Jira work items');
    expect(jiraWrites()).toBe(before);
    expect(forge.issues.size).toBe(5);
    expect(page.text()).toContain('updated in another tab');
    expect(page.text()).toContain('LAB-6, LAB-7, LAB-8, LAB-9, LAB-10');
    await page.click('Delete sample Jira work items');
    expect(forge.issues.size).toBe(0);
  });

  it('does not create more work items than the tab listed', async () => {
    const page = await loadDemoPage();
    await page.click('Create sample Jira work items...');
    await page.choose('sample-project', { value: '20001' });
    expect(page.text()).toContain('Creates 5 work items:');
    await callOk(ALICE, 'saveTest', { caseId: DEMO, name: 'Leak Test', dependsOn: ['fixture'], procedureRevision: 'v1' });
    await page.click('Create');
    expect(jiraWrites()).toBe(0);
    expect((await openCase(ALICE)).sampleOperation).toBeUndefined();
    expect(page.text()).toContain('updated in another tab');
    expect(page.text()).toContain('Creates 6 work items:');
    await page.click('Create');
    expect(forge.issues.size).toBe(6);
  });

  it('refuses a missing or different version or list', async () => {
    await callOk(ALICE, 'loadDemo');
    const plan = planShown(await openCase(ALICE)) as any;
    for (const payload of [{ projectId: '20001' }, { ...plan, version: undefined }, { ...plan, version: plan.version - 1 }, { ...plan, testIds: plan.testIds.slice(1) }]) {
      expect(await call(ALICE, 'createSampleIssues', payload)).toMatchObject(refusal);
    }
    expect(jiraWrites()).toBe(0);
    await createSamples(ALICE);
    const list = listShown(await openCase(ALICE)) as any;
    for (const payload of [{}, { ...list, version: undefined }, { ...list, version: list.version - 1 }, { ...list, issueKeys: list.issueKeys.slice(1) }]) {
      expect(await call(ALICE, 'deleteSampleIssues', payload)).toMatchObject(refusal);
    }
    expect(forge.issues.size).toBe(5);
    expect(jiraWrites()).toBe(1);
  });
});

describe('real site: related work items disappear once the case changes', () => {
  const LISTED = 'Source: Jira issue links';
  const pageWithList = async (): Promise<Page> => {
    await callOk(ALICE, 'loadDemo');
    const { case: record } = await createSamples(ALICE);
    forge.addIssue({ key: 'LAB-50', summary: 'Leak test', blocks: [record.changeIssue.id] });
    const page = await Page.open(ALICE);
    await page.click('Find related work items');
    expect(page.text()).toContain(LISTED);
    expect(page.text()).toContain('Leak test is blocked by Not registered');
    return page;
  };

  it.each([
    ['deleting the sample work items', 'Delete sample Jira work items'],
    ['unlinking the change', 'Unlink'],
    ['resetting the demo', 'Reset Demo'],
  ])('after %s', async (_name, button) => {
    const page = await pageWithList();
    await page.click(button);
    expect(page.text()).not.toContain(LISTED);
    expect(page.text()).not.toContain('Leak test');
    expect(page.button('Find related work items').props.isDisabled).toBe(true);
  });

  it('after another edit, and can be looked up again', async () => {
    const page = await pageWithList();
    await page.click('Unlink', page.all('Inline').find((node) => page.text(node).startsWith('Visual Inspection') && page.text(node).endsWith('Unlink')));
    expect(page.text()).not.toContain(LISTED);
    await page.click('Find related work items');
    expect(page.text()).toContain('is blocked by Not registered');
  });

  it('stays while only the what-if changes', async () => {
    const page = await pageWithList();
    await page.click('F1 -> F2');
    expect(page.text()).toContain(LISTED);
  });

  it('says so calmly when the change has no links', async () => {
    forge.addIssue({ key: 'LAB-60' });
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'linkIssue', { caseId: DEMO, issueKey: 'LAB-60' });
    const page = await Page.open(ALICE);
    await page.click('Find related work items');
    expect(page.text()).toContain('The change has no linked work items yet.');
    expect(page.text()).not.toContain('That did not work');
  });
});
