import {
  findPathToTest,
  indexComponents,
  resolveDependencyClosure,
  takeSnapshot,
  type ComponentIndex,
} from './dependencies';
import type {
  CaseRecord,
  Change,
  ComponentNode,
  EvaluationFacts,
  EvidenceRecord,
  RetestEvaluation,
  RevisionDifference,
  RevisionPair,
  TestEvaluation,
  TestRecord,
  VerdictCounts,
} from './types';

export class UnknownComponentError extends Error {
  constructor(readonly componentId: string) {
    super(`Component "${componentId}" is not part of this case.`);
    this.name = 'UnknownComponentError';
  }
}

const newestFirst = (a: EvidenceRecord, b: EvidenceRecord): number =>
  Date.parse(b.recordedAt) - Date.parse(a.recordedAt) ||
  b.sequence - a.sequence ||
  (a.id < b.id ? 1 : -1);

function sameSnapshot(a: readonly RevisionPair[], b: readonly RevisionPair[]): boolean {
  if (a.length !== b.length) return false;
  const revisions = new Map(a.map((pair) => [pair.componentId, pair.revision]));
  return revisions.size === b.length && b.every((pair) => revisions.get(pair.componentId) === pair.revision);
}

function compareSnapshots(
  recorded: readonly RevisionPair[],
  required: readonly RevisionPair[],
  components: ComponentIndex,
): RevisionDifference[] {
  const before = new Map(recorded.map((pair) => [pair.componentId, pair.revision]));
  const after = new Map(required.map((pair) => [pair.componentId, pair.revision]));
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((componentId) => {
    const from = before.get(componentId) ?? null;
    const to = after.get(componentId) ?? null;
    if (from === to) return [];
    const kind = from === null ? 'added' : to === null ? 'removed' : 'revision';
    return [{ componentId, name: components.get(componentId)?.name ?? componentId, kind, from, to }];
  });
}

function describeDifference({ name, kind, from, to }: RevisionDifference): string {
  if (kind === 'added') return `${name} (added at ${to})`;
  if (kind === 'removed') return `${name} (removed, was ${from})`;
  return `${name} (${from} -> ${to})`;
}

const formatDate = (iso: string): string => iso.slice(0, 10);

function describeEvidence(record: EvidenceRecord, components: ComponentIndex): string {
  const revisions = record.snapshot
    .map(({ componentId, revision }) => `${components.get(componentId)?.name ?? componentId} ${revision}`)
    .join(', ');
  return `${record.result} ${record.id} on ${formatDate(record.recordedAt)} with ${revisions}, procedure ${record.procedureRevision}.`;
}

function evaluateTest(
  test: TestRecord,
  caseRecord: CaseRecord,
  components: ComponentIndex,
  change: Change,
  facts: EvaluationFacts,
): TestEvaluation {
  const changed = components.get(change.componentId) as ComponentNode;
  const nameOf = (id: string): string => components.get(id)?.name ?? id;
  const base = { testId: test.id, testName: test.name, issueKey: test.issue?.key ?? null };
  const unknown = (
    details: Pick<TestEvaluation, 'reasonCode' | 'explanation' | 'causalPath' | 'evidenceSummary'> &
      Partial<TestEvaluation>,
  ): TestEvaluation => ({
    ...base,
    verdict: 'Unknown',
    differences: [],
    evidenceId: null,
    requiredRevisions: [],
    notes: [],
    ...details,
  });

  const closure = resolveDependencyClosure(test.dependsOn, components);
  if (closure.status === 'cycle') {
    const loop = closure.cycle.map(nameOf);
    return unknown({
      reasonCode: 'CYCLE_DETECTED',
      explanation: `The dependency map loops (${loop.join(' -> ')}), so the revisions this test relies on cannot be settled.`,
      causalPath: [...loop, test.name],
      evidenceSummary: 'Not compared because the dependency map loops.',
      notes: ['Remove one dependency from the loop to get a verdict.'],
    });
  }
  if (closure.status === 'missing') {
    const requiredBy = closure.requiredBy ? nameOf(closure.requiredBy) : test.name;
    return unknown({
      reasonCode: 'MISSING_DEPENDENCY',
      explanation: `${requiredBy} depends on "${closure.missingId}", which is not registered in this case.`,
      causalPath: [
        `${closure.missingId} (not registered)`,
        ...(closure.requiredBy ? [nameOf(closure.requiredBy)] : []),
        test.name,
      ],
      evidenceSummary: 'Not compared because a dependency is missing.',
      notes: ['Choose a registered component in its place, or remove the reference. Then record a new result.'],
    });
  }
  if (closure.componentIds.length === 0) {
    return unknown({
      reasonCode: 'MISSING_DEPENDENCY',
      explanation: 'No component is declared for this test, so there is nothing to compare its evidence against.',
      causalPath: ['No declared component', test.name],
      evidenceSummary: 'Not compared because no component is declared.',
      notes: ['Declare the components this test uses.'],
    });
  }

  const required = takeSnapshot(closure.componentIds, components, change);
  const labelWithRevision = (id: string): string => {
    const revision = required.find((pair) => pair.componentId === id)?.revision;
    return revision ? `${nameOf(id)} (${revision})` : nameOf(id);
  };
  const reachesChange = closure.componentIds.includes(changed.id);
  const changeLabel =
    changed.currentRevision === change.targetRevision
      ? `${changed.name} (${change.targetRevision})`
      : `${changed.name} (${changed.currentRevision} -> ${change.targetRevision})`;
  /** Deepest dependency of the chain that explains this test, cause first. */
  const standingPath = (): string[] => {
    const chains = closure.componentIds.map((id) => findPathToTest(test.dependsOn, id, components));
    const chain = reachesChange
      ? findPathToTest(test.dependsOn, changed.id, components)
      : chains.reduce((longest, next) => (next.length > longest.length ? next : longest));
    return [...chain.map((id) => (id === changed.id ? changeLabel : labelWithRevision(id))), test.name];
  };

  if (test.issue && facts.unreadableIssueIds?.includes(test.issue.id)) {
    return unknown({
      reasonCode: 'SOURCE_UNREADABLE',
      explanation: `The linked work item ${test.issue.key} cannot be read with your Jira permissions, so its evidence is not relied on.`,
      causalPath: standingPath(),
      evidenceSummary: 'Withheld because the linked work item cannot be read.',
      requiredRevisions: required,
      notes: [`Restore access to ${test.issue.key}, or unlink it from this test.`],
    });
  }
  if (test.issue && facts.uncheckedIssueIds?.includes(test.issue.id)) {
    return unknown({
      reasonCode: 'SOURCE_UNVERIFIED',
      explanation: `The linked work item ${test.issue.key} could not be checked because Jira did not answer the request, so the evidence of this test is not relied on.`,
      causalPath: standingPath(),
      evidenceSummary: 'Withheld until the linked work item can be checked.',
      requiredRevisions: required,
      notes: ['This says nothing about the work item itself. Reload to check again.'],
    });
  }

  const history = caseRecord.evidence.filter((record) => record.testId === test.id).sort(newestFirst);
  if (history.length === 0) {
    return unknown({
      reasonCode: 'MISSING_EVIDENCE',
      explanation: 'No result has been recorded for this test.',
      causalPath: standingPath(),
      evidenceSummary: 'No recorded result.',
      requiredRevisions: required,
      notes: ['Run the test and record the result before relying on it.'],
    });
  }

  const matching = history.filter((record) => sameSnapshot(record.snapshot, required));
  const latest = matching[0];
  if (latest?.result === 'Fail') {
    const olderPass = matching.some((record) => record.result === 'Pass');
    return {
      ...base,
      verdict: 'Rerun',
      reasonCode: 'LATEST_FAILED',
      explanation: 'The most recent result under exactly these revisions is a Fail.',
      causalPath: standingPath(),
      differences: [],
      evidenceId: latest.id,
      evidenceSummary: describeEvidence(latest, components),
      requiredRevisions: required,
      notes: olderPass ? ['An older Pass exists under the same revisions. It does not outrank the newer Fail.'] : [],
    };
  }

  if (latest) {
    const firstFail = matching.findIndex((record) => record.result === 'Fail');
    const passes = firstFail < 0 ? matching : matching.slice(0, firstFail);
    const accepted = [test.procedureRevision, ...test.acceptedProcedureRevisions];
    const usable = passes.find((record) => accepted.includes(record.procedureRevision));
    if (!usable) {
      return unknown({
        reasonCode: 'PROCEDURE_DRIFT',
        explanation: `The components match, but the Pass used procedure ${latest.procedureRevision} and the test now specifies ${test.procedureRevision}.`,
        causalPath: [...standingPath().slice(0, -1), `${test.name} (procedure ${latest.procedureRevision} -> ${test.procedureRevision})`],
        evidenceId: latest.id,
        evidenceSummary: describeEvidence(latest, components),
        requiredRevisions: required,
        notes: [`Confirm that ${latest.procedureRevision} results still apply under ${test.procedureRevision}, or rerun the test.`],
      });
    }
    return {
      ...base,
      verdict: 'Reusable',
      reasonCode: 'REUSABLE_MATCH',
      explanation: reachesChange
        ? 'A Pass is recorded under exactly these revisions.'
        : `This test does not depend on ${changed.name}. Its Pass still matches every revision it relies on.`,
      causalPath: standingPath(),
      differences: [],
      evidenceId: usable.id,
      evidenceSummary: describeEvidence(usable, components),
      requiredRevisions: required,
      notes:
        usable.procedureRevision === test.procedureRevision
          ? []
          : [`A reviewer accepted procedure ${usable.procedureRevision} results under ${test.procedureRevision}.`],
    };
  }

  const reference = history.find((record) => record.result === 'Pass') ?? (history[0] as EvidenceRecord);
  const differences = compareSnapshots(reference.snapshot, required, components);
  const cause = differences.find((difference) => difference.componentId === changed.id) ?? (differences[0] as RevisionDifference);
  const others = differences.filter((difference) => difference !== cause);
  const chain =
    cause.kind === 'removed' ? [cause.componentId] : findPathToTest(test.dependsOn, cause.componentId, components);
  return {
    ...base,
    verdict: 'Rerun',
    reasonCode: 'DEPENDENCY_CHANGED',
    explanation:
      reference.result === 'Pass'
        ? `The last Pass was recorded before this change: ${differences.map(describeDifference).join('; ')}.`
        : `No Pass is recorded, and no result exists under these revisions: ${differences.map(describeDifference).join('; ')}.`,
    causalPath: [
      ...chain.map((id) => (id === cause.componentId ? describeDifference(cause) : labelWithRevision(id))),
      test.name,
    ],
    differences,
    evidenceId: reference.id,
    evidenceSummary: describeEvidence(reference, components),
    requiredRevisions: required,
    notes: others.length > 0 ? [`Also changed since that result: ${others.map(describeDifference).join('; ')}.`] : [],
  };
}

function countVerdicts(tests: readonly TestEvaluation[]): VerdictCounts {
  const count = (verdict: TestEvaluation['verdict']): number => tests.filter((test) => test.verdict === verdict).length;
  return { total: tests.length, rerun: count('Rerun'), reusable: count('Reusable'), unknown: count('Unknown') };
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * Decides, for every test in the case, whether its recorded evidence still applies once
 * `change` is in force. Pure: it reads its arguments, mutates nothing and uses no clock.
 */
export function evaluateRetest(
  caseRecord: CaseRecord,
  change: Change,
  facts: EvaluationFacts = {},
): RetestEvaluation {
  const components = indexComponents(caseRecord.components);
  const changed = components.get(change.componentId);
  if (!changed) throw new UnknownComponentError(change.componentId);

  const run = (targetRevision: string): TestEvaluation[] =>
    caseRecord.tests.map((test) =>
      evaluateTest(test, caseRecord, components, { componentId: changed.id, targetRevision }, facts),
    );
  const tests = run(change.targetRevision);
  const isBaseline = change.targetRevision === changed.currentRevision;
  const before = isBaseline ? tests : run(changed.currentRevision);
  const coveredIds = before.filter((test) => test.verdict === 'Reusable').map((test) => test.testId);
  const invalidatedTestIds = coveredIds.filter(
    (id) => tests.find((test) => test.testId === id)?.verdict !== 'Reusable',
  );
  const counts = countVerdicts(tests);

  const notes: string[] = [];
  if (counts.unknown > 0) {
    notes.push(`${plural(counts.unknown, 'test')} could not be decided. Unknown is not a pass.`);
  }
  if (!isBaseline && !changed.candidateRevisions.includes(change.targetRevision)) {
    notes.push(`${change.targetRevision} is not a registered revision of ${changed.name}. Check the spelling.`);
  }

  const headline =
    counts.total === 0
      ? 'This case has no tests yet.'
      : isBaseline
        ? `${changed.name} stays at ${changed.currentRevision}. ${coveredIds.length} of ${plural(counts.total, 'test')} covered by a matching Pass.`
        : `${changed.name}: ${changed.currentRevision} -> ${change.targetRevision}. ${invalidatedTestIds.length} of ${plural(coveredIds.length, 'passing test')} invalidated.`;

  return {
    caseId: caseRecord.id,
    change: {
      componentId: changed.id,
      componentName: changed.name,
      fromRevision: changed.currentRevision,
      toRevision: change.targetRevision,
      isBaseline,
    },
    counts,
    invalidatedTestIds,
    coveredBefore: coveredIds.length,
    headline,
    tests,
    notes,
  };
}

/** The result in one line, worded the same for the action and for the Jira comment. */
export const verdictSummary = ({ headline, counts }: RetestEvaluation): string =>
  `${headline} Rerun ${counts.rerun}, reusable ${counts.reusable}, unknown ${counts.unknown}.`;
