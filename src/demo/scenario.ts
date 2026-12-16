import { indexComponents, resolveDependencyClosure, takeSnapshot } from '../engine';
import type { CaseRecord, ComponentNode, EvidenceRecord, TestRecord } from '../engine';

export const DEMO_CASE_ID = 'ECO-104';

const COMPONENTS: ComponentNode[] = [
  { id: 'fixture', name: 'Fixture', currentRevision: 'F1', candidateRevisions: ['F2'], dependsOn: [] },
  { id: 'bend-rig', name: 'Bend Measurement Rig', currentRevision: 'R1', candidateRevisions: ['R2'], dependsOn: ['fixture'] },
  { id: 'probe', name: 'Electrical Probe', currentRevision: 'P1', candidateRevisions: ['P2'], dependsOn: [] },
  { id: 'camera', name: 'Camera', currentRevision: 'C1', candidateRevisions: ['C2'], dependsOn: [] },
];

const TESTS: TestRecord[] = [
  { id: 'bend-displacement', name: 'Bend Displacement Test', dependsOn: ['bend-rig'], procedureRevision: 'v1', acceptedProcedureRevisions: [] },
  { id: 'cyclic-fatigue', name: 'Cyclic Fatigue Test (10k)', dependsOn: ['bend-rig'], procedureRevision: 'v1', acceptedProcedureRevisions: [] },
  { id: 'electrical-continuity', name: 'Electrical Continuity Test', dependsOn: ['probe'], procedureRevision: 'v1', acceptedProcedureRevisions: [] },
  { id: 'visual-inspection', name: 'Visual Inspection', dependsOn: ['camera'], procedureRevision: 'v1', acceptedProcedureRevisions: [] },
];

const RESULTS: ReadonlyArray<{ testId: string; recordedAt: string; note: string }> = [
  { testId: 'bend-displacement', recordedAt: '2026-12-01T09:20:00.000Z', note: '12.4 mm tip displacement at 40 kPa. Limit is 11 mm or more.' },
  { testId: 'cyclic-fatigue', recordedAt: '2026-12-03T16:05:00.000Z', note: '10,000 cycles at 1 Hz, no leak.' },
  { testId: 'electrical-continuity', recordedAt: '2026-12-01T13:45:00.000Z', note: '1.8 ohm across the heater trace. Limit is 2.5 ohm.' },
  { testId: 'visual-inspection', recordedAt: '2026-12-02T10:10:00.000Z', note: 'No voids or delamination at 20x.' },
];

/** Four tests, all passing at the current revisions. Synthetic data, no Jira access needed. */
export function buildDemoCase(now: string): CaseRecord {
  const components = structuredClone(COMPONENTS);
  const tests = structuredClone(TESTS);
  const index = indexComponents(components);
  const evidence = RESULTS.map(({ testId, recordedAt, note }, position): EvidenceRecord => {
    const test = tests.find((candidate) => candidate.id === testId) as TestRecord;
    const closure = resolveDependencyClosure(test.dependsOn, index);
    const componentIds = closure.status === 'ok' ? closure.componentIds : [];
    return {
      id: `EV-${position + 1}`,
      testId,
      result: 'Pass',
      snapshot: takeSnapshot(componentIds, index),
      procedureRevision: test.procedureRevision,
      recordedAt,
      sequence: position + 1,
      note,
    };
  });
  return {
    id: DEMO_CASE_ID,
    kind: 'sample',
    title: 'ECO-104: Fixture Upgrade F1 -> F2',
    subject: 'Soft-Actuator Prototype Bench',
    components,
    tests,
    retiredComponentIds: [],
    evidence,
    createdIssues: [],
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}
