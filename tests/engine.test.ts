import { describe, expect, it } from 'vitest';
import { buildDemoCase } from '../src/demo/scenario';
import {
  evaluateRetest,
  indexComponents,
  resolveDependencyClosure,
  UnknownComponentError,
  type CaseRecord,
  type ComponentNode,
  type EvidenceRecord,
  type TestEvaluation,
} from '../src/engine';

const F2 = { componentId: 'fixture', targetRevision: 'F2' };
const BASELINE = { componentId: 'fixture', targetRevision: 'F1' };

const demo = (edit: (record: CaseRecord) => void = () => {}): CaseRecord => {
  const record = buildDemoCase('2026-12-16T00:00:00.000Z');
  edit(record);
  return record;
};

const verdictOf = (record: CaseRecord, testId: string, change = F2): TestEvaluation => {
  const found = evaluateRetest(record, change).tests.find((test) => test.testId === testId);
  if (!found) throw new Error(`no test ${testId}`);
  return found;
};

const bendResult = (fields: Partial<EvidenceRecord>): EvidenceRecord => ({
  id: 'EV-X',
  testId: 'bend-displacement',
  result: 'Pass',
  snapshot: [
    { componentId: 'bend-rig', revision: 'R1' },
    { componentId: 'fixture', revision: 'F2' },
  ],
  procedureRevision: 'v1',
  recordedAt: '2026-12-10T00:00:00.000Z',
  sequence: 50,
  ...fields,
});

const component = (id: string, dependsOn: string[] = []): ComponentNode => ({
  id,
  name: id.toUpperCase(),
  currentRevision: '1',
  candidateRevisions: ['2'],
  dependsOn,
});

describe('demo scenario', () => {
  it('starts with four tests covered at the current revisions', () => {
    const result = evaluateRetest(demo(), BASELINE);
    expect(result.counts).toEqual({ total: 4, rerun: 0, reusable: 4, unknown: 0 });
    expect(result.change.isBaseline).toBe(true);
    expect(result.invalidatedTestIds).toEqual([]);
  });

  it('F1 -> F2 invalidates the two tests that reach the fixture through the bend rig', () => {
    const result = evaluateRetest(demo(), F2);
    expect(result.counts).toEqual({ total: 4, rerun: 2, reusable: 2, unknown: 0 });
    expect(result.invalidatedTestIds).toEqual(['bend-displacement', 'cyclic-fatigue']);
    expect(result.headline).toBe('Fixture: F1 -> F2. 2 of 4 passing tests invalidated.');
    expect(result.tests.map((test) => test.reasonCode)).toEqual([
      'DEPENDENCY_CHANGED', 'DEPENDENCY_CHANGED', 'REUSABLE_MATCH', 'REUSABLE_MATCH',
    ]);
  });

  it.each([
    ['camera', 'C2', ['visual-inspection']],
    ['probe', 'P2', ['electrical-continuity']],
    ['bend-rig', 'R2', ['bend-displacement', 'cyclic-fatigue']],
  ])('%s -> %s invalidates only %j', (componentId, targetRevision, invalidated) => {
    const result = evaluateRetest(demo(), { componentId, targetRevision });
    expect(result.invalidatedTestIds).toEqual(invalidated);
    expect(result.counts.rerun).toBe(invalidated.length);
    expect(result.counts.reusable).toBe(4 - invalidated.length);
  });

  it('gives the causal path from the changed part to the test', () => {
    const bend = verdictOf(demo(), 'bend-displacement');
    expect(bend.causalPath).toEqual(['Fixture (F1 -> F2)', 'Bend Measurement Rig (R1)', 'Bend Displacement Test']);
    expect(bend.evidenceId).toBe('EV-1');
    expect(bend.evidenceSummary).toBe('Pass EV-1 on 2026-12-01 with Bend Measurement Rig R1, Fixture F1, procedure v1.');
    expect(verdictOf(demo(), 'visual-inspection').causalPath).toEqual(['Camera (C1)', 'Visual Inspection']);
  });

  it('a Pass under F2 leaves one rerun', () => {
    const result = evaluateRetest(demo((record) => record.evidence.push(bendResult({}))), F2);
    expect(result.counts).toEqual({ total: 4, rerun: 1, reusable: 3, unknown: 0 });
    expect(result.tests[0]).toMatchObject({ verdict: 'Reusable', reasonCode: 'REUSABLE_MATCH', evidenceId: 'EV-X' });
    expect(result.headline).toContain('1 of 4 passing tests invalidated');
  });
});

describe('evidence rules', () => {
  it('the latest Fail outranks an older Pass under the same revisions', () => {
    const record = demo((draft) => draft.evidence.push(
      bendResult({ id: 'OLD-PASS', sequence: 50 }),
      bendResult({ id: 'NEW-FAIL', result: 'Fail', recordedAt: '2026-12-11T00:00:00.000Z', sequence: 51 }),
    ));
    const bend = verdictOf(record, 'bend-displacement');
    expect(bend).toMatchObject({ verdict: 'Rerun', reasonCode: 'LATEST_FAILED', evidenceId: 'NEW-FAIL' });
    expect(bend.notes[0]).toContain('does not outrank');
  });

  it('a Fail at the current revisions counts even though the demo Pass exists', () => {
    const record = demo((draft) => draft.evidence.push(bendResult({
      result: 'Fail',
      snapshot: [{ componentId: 'fixture', revision: 'F1' }, { componentId: 'bend-rig', revision: 'R1' }],
    })));
    expect(verdictOf(record, 'bend-displacement', BASELINE).reasonCode).toBe('LATEST_FAILED');
  });

  it('a newer Pass after a Fail is reusable, in whatever order the records are stored', () => {
    const pass = bendResult({ id: 'RETEST', recordedAt: '2026-12-12T00:00:00.000Z', sequence: 52 });
    const fail = bendResult({ id: 'FAIL', result: 'Fail', recordedAt: '2026-12-11T00:00:00.000Z', sequence: 51 });
    for (const order of [[pass, fail], [fail, pass]]) {
      const bend = verdictOf(demo((draft) => draft.evidence.push(...order)), 'bend-displacement');
      expect(bend).toMatchObject({ reasonCode: 'REUSABLE_MATCH', evidenceId: 'RETEST' });
    }
  });

  it('breaks a timestamp tie by sequence', () => {
    const record = demo((draft) => draft.evidence.push(
      bendResult({ id: 'A-LATER', result: 'Fail', sequence: 51 }),
      bendResult({ id: 'Z-EARLIER', sequence: 50 }),
    ));
    expect(verdictOf(record, 'bend-displacement').evidenceId).toBe('A-LATER');
  });

  it('a Fail under another revision does not decide the target revision', () => {
    const record = demo((draft) => draft.evidence.push(bendResult({ result: 'Fail' })));
    expect(verdictOf(record, 'bend-displacement', BASELINE).reasonCode).toBe('REUSABLE_MATCH');
    expect(verdictOf(record, 'bend-displacement', F2).reasonCode).toBe('LATEST_FAILED');
  });

  it('needs every transitive revision to match', () => {
    const record = demo((draft) => draft.evidence.push(bendResult({ snapshot: [{ componentId: 'bend-rig', revision: 'R1' }] })));
    expect(verdictOf(record, 'bend-displacement').reasonCode).toBe('DEPENDENCY_CHANGED');
  });

  it('missing evidence is Unknown', () => {
    const record = demo((draft) => { draft.evidence = draft.evidence.filter((item) => item.testId !== 'bend-displacement'); });
    expect(verdictOf(record, 'bend-displacement')).toMatchObject({ verdict: 'Unknown', reasonCode: 'MISSING_EVIDENCE', evidenceId: null });
  });

  it('an unconfirmed procedure change is Unknown, and a confirmed one is reusable', () => {
    const drifted = demo((draft) => { draft.tests[2]!.procedureRevision = 'v2'; });
    expect(verdictOf(drifted, 'electrical-continuity')).toMatchObject({ verdict: 'Unknown', reasonCode: 'PROCEDURE_DRIFT' });
    drifted.tests[2]!.acceptedProcedureRevisions = ['v1'];
    const accepted = verdictOf(drifted, 'electrical-continuity');
    expect(accepted).toMatchObject({ verdict: 'Reusable', reasonCode: 'REUSABLE_MATCH' });
    expect(accepted.notes[0]).toContain('reviewer accepted');
  });

  it('an unreadable linked work item is Unknown', () => {
    const record = demo((draft) => { draft.tests[3]!.issue = { id: '77', key: 'LAB-7' }; });
    const visual = evaluateRetest(record, F2, { unreadableIssueIds: ['77'] }).tests[3]!;
    expect(visual).toMatchObject({ verdict: 'Unknown', reasonCode: 'SOURCE_UNREADABLE', evidenceId: null });
    expect(visual.evidenceSummary).not.toContain('EV-');
  });
});

describe('dependency graph', () => {
  it('a cycle is Unknown and does not affect other tests', () => {
    const record = demo((draft) => { draft.components[0]!.dependsOn = ['bend-rig']; });
    const result = evaluateRetest(record, F2);
    expect(result.counts).toEqual({ total: 4, rerun: 0, reusable: 2, unknown: 2 });
    expect(result.tests[0]).toMatchObject({ verdict: 'Unknown', reasonCode: 'CYCLE_DETECTED' });
    expect(result.tests[0]!.explanation).toContain('Bend Measurement Rig -> Fixture -> Bend Measurement Rig');
  });

  it('a self reference is a cycle', () => {
    expect(resolveDependencyClosure(['a'], indexComponents([component('a', ['a'])]))).toEqual({ status: 'cycle', cycle: ['a', 'a'] });
  });

  it('a missing component is Unknown and names the gap', () => {
    const record = demo((draft) => { draft.components = draft.components.filter((item) => item.id !== 'camera'); });
    expect(verdictOf(record, 'visual-inspection')).toMatchObject({
      verdict: 'Unknown', reasonCode: 'MISSING_DEPENDENCY', causalPath: ['camera (not registered)', 'Visual Inspection'],
    });
  });

  it('a test without declared components is Unknown, never reusable', () => {
    const record = demo((draft) => { draft.tests[3]!.dependsOn = []; draft.evidence[3]!.snapshot = []; });
    expect(verdictOf(record, 'visual-inspection').reasonCode).toBe('MISSING_DEPENDENCY');
  });

  it('a cycle outranks a missing reference', () => {
    const index = indexComponents([component('a', ['ghost', 'b']), component('b', ['a'])]);
    expect(resolveDependencyClosure(['a'], index).status).toBe('cycle');
  });

  it('a shared dependency reached twice is not a cycle', () => {
    const index = indexComponents([component('a', ['b', 'c']), component('b', ['d']), component('c', ['d']), component('d')]);
    expect(resolveDependencyClosure(['a'], index)).toEqual({ status: 'ok', componentIds: ['a', 'b', 'c', 'd'] });
  });

  it('added and removed dependencies require a rerun', () => {
    const added = demo((draft) => { draft.tests[3]!.dependsOn = ['camera', 'probe']; });
    expect(verdictOf(added, 'visual-inspection', BASELINE)).toMatchObject({
      reasonCode: 'DEPENDENCY_CHANGED', causalPath: ['Electrical Probe (added at P1)', 'Visual Inspection'],
    });
    const removed = demo((draft) => { draft.components[1]!.dependsOn = []; });
    expect(verdictOf(removed, 'bend-displacement', BASELINE)).toMatchObject({
      reasonCode: 'DEPENDENCY_CHANGED', causalPath: ['Fixture (removed, was F1)', 'Bend Displacement Test'],
    });
  });

  it('reports every difference when several parts moved', () => {
    const record = demo((draft) => { draft.components[1]!.currentRevision = 'R2'; });
    const bend = verdictOf(record, 'bend-displacement');
    expect(bend.differences.map((difference) => difference.componentId)).toEqual(['bend-rig', 'fixture']);
    expect(bend.causalPath[0]).toBe('Fixture (F1 -> F2)');
    expect(bend.notes[0]).toContain('Bend Measurement Rig (R1 -> R2)');
  });
});

describe('determinism', () => {
  it('does not mutate its input', () => {
    const freeze = (value: unknown): unknown => {
      if (value && typeof value === 'object') Object.values(Object.freeze(value)).forEach(freeze);
      return value;
    };
    const record = freeze(demo()) as CaseRecord;
    expect(() => evaluateRetest(record, F2)).not.toThrow();
  });

  it('gives the same verdicts when stored lists are reordered', () => {
    const byId = (record: CaseRecord): unknown =>
      [...evaluateRetest(record, F2).tests].sort((a, b) => a.testId.localeCompare(b.testId));
    const shuffled = demo((draft) => { draft.components.reverse(); draft.tests.reverse(); draft.evidence.reverse(); });
    expect(byId(shuffled)).toEqual(byId(demo()));
  });

  it('rejects a component that is not in the case', () => {
    expect(() => evaluateRetest(demo(), { componentId: 'ghost', targetRevision: '1' })).toThrow(UnknownComponentError);
  });

  it('flags a target revision nobody registered', () => {
    expect(evaluateRetest(demo(), { componentId: 'fixture', targetRevision: 'F9' }).notes[0]).toContain('not a registered revision');
  });
});
