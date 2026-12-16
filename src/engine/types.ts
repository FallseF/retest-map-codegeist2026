/** A physical or logical item a test result depends on: a fixture, a rig, a probe. */
export interface ComponentNode {
  id: string;
  name: string;
  currentRevision: string;
  /** Revisions offered as one-click what-if targets. */
  candidateRevisions: string[];
  /** Ids of the components this one is built on. */
  dependsOn: string[];
}

export interface IssueLink {
  id: string;
  key: string;
}

export interface TestRecord {
  id: string;
  name: string;
  /** Ids of the components the test uses directly. */
  dependsOn: string[];
  procedureRevision: string;
  /** Older procedure revisions a person has confirmed as equivalent to the current one. */
  acceptedProcedureRevisions: string[];
  issue?: IssueLink;
}

export type EvidenceResult = 'Pass' | 'Fail';

export interface RevisionPair {
  componentId: string;
  revision: string;
}

/** One executed test, together with the exact revisions it was executed against. */
export interface EvidenceRecord {
  id: string;
  testId: string;
  result: EvidenceResult;
  snapshot: RevisionPair[];
  procedureRevision: string;
  recordedAt: string;
  /** Per-case counter. Breaks ties when two records share a timestamp. */
  sequence: number;
  note?: string;
}

export type CaseKind = 'sample' | 'live';

/** A Jira work item this app created. */
export interface CreatedIssue extends IssueLink {
  /** Jira answered 404 when it was to be deleted: it is gone, or this user can no longer see it. */
  unverified?: boolean;
}

/** One sample work item to create. `testId` null stands for the change itself. */
export interface SampleTarget {
  testId: string | null;
  name: string;
}

/** The number is written on the work item, so that targets with the same name stay apart. */
export interface NumberedTarget extends SampleTarget {
  number: number;
}

/** Saved before Jira is asked to create anything, so that an interrupted attempt can be traced. */
export interface SampleOperation {
  id: string;
  projectId: string;
  startedAt: string;
  /** Targets whose work item is not confirmed yet. */
  targets: NumberedTarget[];
}

export interface CaseRecord {
  id: string;
  kind: CaseKind;
  title: string;
  subject: string;
  changeIssue?: IssueLink;
  components: ComponentNode[];
  tests: TestRecord[];
  /** Ids of deleted components. A new component never gets one of them, so it cannot inherit old results. */
  retiredComponentIds: string[];
  evidence: EvidenceRecord[];
  /** Jira work items this app created for the case. Only these can be deleted by the app. */
  createdIssues: CreatedIssue[];
  /** Set while sample work items are being created, or when that was interrupted. */
  sampleOperation?: SampleOperation;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface Change {
  componentId: string;
  targetRevision: string;
}

export type TestVerdict = 'Rerun' | 'Reusable' | 'Unknown';

export type ReasonCode =
  | 'REUSABLE_MATCH'
  | 'DEPENDENCY_CHANGED'
  | 'LATEST_FAILED'
  | 'PROCEDURE_DRIFT'
  | 'MISSING_EVIDENCE'
  | 'MISSING_DEPENDENCY'
  | 'CYCLE_DETECTED'
  | 'SOURCE_UNREADABLE'
  | 'SOURCE_UNVERIFIED';

export interface RevisionDifference {
  componentId: string;
  name: string;
  kind: 'revision' | 'added' | 'removed';
  from: string | null;
  to: string | null;
}

export interface TestEvaluation {
  testId: string;
  testName: string;
  issueKey: string | null;
  verdict: TestVerdict;
  reasonCode: ReasonCode;
  /** One sentence a test engineer can act on. */
  explanation: string;
  /** Root cause first, test last. */
  causalPath: string[];
  differences: RevisionDifference[];
  evidenceId: string | null;
  evidenceSummary: string;
  /** Every component the test relies on, directly or through another component. */
  requiredRevisions: RevisionPair[];
  notes: string[];
}

export interface VerdictCounts {
  total: number;
  rerun: number;
  reusable: number;
  unknown: number;
}

export interface RetestEvaluation {
  caseId: string;
  change: {
    componentId: string;
    componentName: string;
    fromRevision: string;
    toRevision: string;
    isBaseline: boolean;
  };
  counts: VerdictCounts;
  /** Tests that are reusable today and stop being reusable under the change. */
  invalidatedTestIds: string[];
  coveredBefore: number;
  headline: string;
  tests: TestEvaluation[];
  notes: string[];
}

export interface EvaluationFacts {
  /** Ids of linked Jira work items that Jira did not return: deleted, or hidden from the current user. */
  unreadableIssueIds?: readonly string[];
  /** Ids of linked Jira work items that could not be checked because the request to Jira failed. */
  uncheckedIssueIds?: readonly string[];
}
