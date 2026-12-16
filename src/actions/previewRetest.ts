import {
  evaluateRetest,
  MAX_REVISION_LENGTH,
  resolveComponent,
  resolveRevision,
  type ComponentNode,
  type RetestEvaluation,
  type TestEvaluation,
} from '../engine';
import { AppError } from '../errors';
import { readJiraFacts, type JiraCheckStatus } from '../service/jiraFacts';
import { CaseStore } from '../storage/caseStore';

export const MAX_PAYLOAD_BYTES = 18_000;
const OPEN_APP = 'In Jira, open Apps > Retest Map';

export interface PreviewInput {
  caseId?: unknown;
  componentId?: unknown;
  targetRevision?: unknown;
}

type PreviewTest = Pick<
  TestEvaluation,
  'testId' | 'testName' | 'issueKey' | 'verdict' | 'reasonCode' | 'explanation' | 'causalPath' | 'evidenceId' | 'evidenceSummary' | 'notes'
>;

export interface PreviewSuccess {
  status: 'ok';
  caseId: string;
  caseTitle: string;
  dataSource: 'sample' | 'live';
  change: RetestEvaluation['change'];
  verdictSummary: string;
  counts: RetestEvaluation['counts'];
  /** Whether the linked Jira work items could be read, and how many could not. */
  jiraCheck: { status: JiraCheckStatus; unreadable: number; unchecked: number };
  tests: PreviewTest[];
  notes: string[];
}

interface ComponentOption {
  componentId: string;
  name: string;
  currentRevision: string;
  candidateRevisions: string[];
  /** Set when `candidateRevisions` is shortened. */
  moreRevisions?: number;
}

export interface PreviewGuidance {
  status: 'needs_input' | 'no_case';
  verdictSummary: string;
  tests: [];
  notes: string[];
  options?: {
    cases?: Array<{ caseId: string; title: string }>;
    components?: ComponentOption[];
    /** Only present when the lists above do not show everything. */
    truncated?: true;
  };
}

export type PreviewResult = PreviewSuccess | PreviewGuidance;

const byteLength = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

function toPreviewTest(test: TestEvaluation): PreviewTest {
  const { testId, testName, issueKey, verdict, reasonCode, explanation, causalPath, evidenceId, evidenceSummary, notes } = test;
  return { testId, testName, issueKey, verdict, reasonCode, explanation, causalPath, evidenceId, evidenceSummary, notes };
}

/** Keeps the answer small enough for chat. Reusable tests are dropped first and the cut is stated. */
function fitToLimit(result: PreviewSuccess): PreviewSuccess {
  if (byteLength(result) <= MAX_PAYLOAD_BYTES) return result;
  const priority = { Unknown: 0, Rerun: 1, Reusable: 2 } as const;
  const total = result.tests.length;
  const withTests = (tests: PreviewTest[]): PreviewSuccess => ({
    ...result,
    tests,
    notes: [
      ...result.notes,
      `${total - tests.length} of ${total} tests are left out of this answer to keep it short. The counts cover all of them. ${OPEN_APP} for the full list.`,
    ],
  });
  let kept: PreviewTest[] = [];
  for (const test of [...result.tests].sort((a, b) => priority[a.verdict] - priority[b.verdict])) {
    if (byteLength(withTests([...kept, test])) <= MAX_PAYLOAD_BYTES) kept = [...kept, test];
  }
  return withTests(kept);
}

/** Revisions shown per component, from generous to none, until the answer fits. */
const REVISION_STEPS = [20, 5, 2, 0];

function guidance(
  verdictSummary: string,
  notes: string[],
  choices: { cases?: Array<{ caseId: string; title: string }>; components?: readonly ComponentNode[] } = {},
): PreviewGuidance {
  const { cases, components } = choices;
  const build = (shownItems: number, shownRevisions: number): PreviewGuidance => {
    const longest = Math.max(0, ...(components ?? []).map((component) => component.candidateRevisions.length));
    const truncated = shownItems < (cases ?? components ?? []).length || shownRevisions < longest;
    return {
      status: 'needs_input',
      verdictSummary,
      tests: [],
      notes: truncated ? [...notes, `The list is shortened. ${OPEN_APP} to see every choice.`] : notes,
      ...(cases || components
        ? {
            options: {
              ...(cases ? { cases: cases.slice(0, shownItems) } : {}),
              ...(components ? { components: components.slice(0, shownItems).map((item) => toOption(item, shownRevisions)) } : {}),
              ...(truncated ? { truncated } : {}),
            },
          }
        : {}),
    };
  };
  const total = (cases ?? components ?? []).length;
  for (const revisions of REVISION_STEPS) {
    const answer = build(total, revisions);
    if (byteLength(answer) <= MAX_PAYLOAD_BYTES) return answer;
  }
  let shown = total;
  while (shown > 0 && byteLength(build(shown, 0)) > MAX_PAYLOAD_BYTES) shown -= 1;
  return build(shown, 0);
}

function toOption(component: ComponentNode, shownRevisions: number): ComponentOption {
  const { id, name, currentRevision, candidateRevisions } = component;
  const left = candidateRevisions.length - shownRevisions;
  return {
    componentId: id,
    name,
    currentRevision,
    candidateRevisions: candidateRevisions.slice(0, shownRevisions),
    ...(left > 0 ? { moreRevisions: left } : {}),
  };
}

/** Repeats what the caller typed, but never more than a line of it. */
const quote = (typed: string): string => {
  const characters = [...typed];
  return `"${characters.length > 60 ? `${characters.slice(0, 60).join('')}...` : typed}"`;
};

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * The single path behind the Rovo agent, the Rovo skill, the MCP tool and the tool preview
 * in the Jira page. `accountId` must come from the invocation context, never from `input`.
 */
export async function previewForAccount(accountId: string | undefined, input: PreviewInput): Promise<PreviewResult> {
  const store = new CaseStore(accountId);
  const index = await store.readIndex();
  const askedCaseId = textOf(input.caseId);

  if (index.cases.length === 0) {
    return {
      status: 'no_case',
      verdictSummary: 'No retest case exists for your account here, so no test can be called reusable.',
      tests: [],
      notes: [
        `${OPEN_APP} and choose Load Realistic Demo Scenario or New Live Case. Then ask again.`,
        'If you already have a case, start this chat from Jira. Cases are stored per Jira site and are not visible from Atlassian Home.',
      ],
    };
  }

  const exact = index.cases.find((entry) => entry.id.toLowerCase() === askedCaseId.toLowerCase());
  const caseId = askedCaseId ? exact?.id : (index.activeCaseId ?? index.cases[0]?.id);
  const caseRecord = caseId ? await store.find(caseId) : undefined;
  if (!caseRecord) {
    return guidance(
      askedCaseId ? `No case ${quote(askedCaseId)} exists for your account.` : 'The case last opened could not be read.',
      ['Choose one of the listed cases. Cases that belong to other people are never shown.'],
      { cases: index.cases.map(({ id, title }) => ({ caseId: id, title })) },
    );
  }

  const typedComponent = textOf(input.componentId);
  const match = resolveComponent(caseRecord, typedComponent);
  if (match.status === 'ambiguous') {
    return guidance(
      `${quote(typedComponent)} matches several components of ${caseRecord.id}.`,
      ['Choose one of the listed components by its componentId. Nothing was evaluated.'],
      { components: match.matches },
    );
  }
  if (match.status === 'none') {
    return guidance(
      typedComponent ? `${quote(typedComponent)} is not a component of ${caseRecord.id}.` : 'Name the component that changes.',
      ['Choose one of the listed components. Nothing was evaluated.'],
      { components: caseRecord.components },
    );
  }
  const { component } = match;
  const typedRevision = textOf(input.targetRevision);
  const revision = resolveRevision(component, typedRevision);
  if (revision.status === 'ambiguous') {
    return guidance(
      `${quote(typedRevision)} matches several revisions of ${component.name}: ${revision.candidates.map(quote).join(', ')}.`,
      ['They differ only in upper and lower case. Choose one exactly as written. Nothing was evaluated.'],
      { components: [component] },
    );
  }
  if (revision.status === 'invalid') {
    return guidance(
      `Name the revision ${component.name} changes to. It is at ${component.currentRevision} now.`,
      [
        ...(typedRevision ? [`A revision has at most ${MAX_REVISION_LENGTH} characters.`] : []),
        'Nothing was evaluated.',
      ],
      { components: [component] },
    );
  }

  const facts = await readJiraFacts(caseRecord);
  const evaluation = evaluateRetest(caseRecord, { componentId: component.id, targetRevision: revision.revision }, facts);
  return fitToLimit({
    status: 'ok',
    caseId: caseRecord.id,
    caseTitle: caseRecord.title,
    dataSource: caseRecord.kind,
    change: evaluation.change,
    verdictSummary: `${evaluation.headline} Rerun ${evaluation.counts.rerun}, reusable ${evaluation.counts.reusable}, unknown ${evaluation.counts.unknown}.`,
    counts: evaluation.counts,
    jiraCheck: {
      status: facts.status,
      unreadable: facts.unreadableIssueIds.length,
      unchecked: facts.uncheckedIssueIds.length,
    },
    tests: evaluation.tests.map(toPreviewTest),
    notes: [
      ...(askedCaseId ? [] : [`No case ID was given. Used ${caseRecord.id}, the case last opened in Retest Map.`]),
      ...(caseRecord.kind === 'sample' ? ['This is synthetic sample data.'] : []),
      ...evaluation.notes,
      ...(facts.warning ? [facts.warning] : []),
    ],
  });
}

interface ActionContext {
  principal?: { accountId?: string };
  accountId?: string;
}

/** Forge entry point for the `preview-retest` action. */
export async function previewRetest(payload: PreviewInput | undefined, context: ActionContext | undefined): Promise<PreviewResult> {
  try {
    return await previewForAccount(context?.principal?.accountId ?? context?.accountId, payload ?? {});
  } catch (error) {
    if (!(error instanceof AppError)) console.error('preview-retest failed', error);
    return guidance(
      error instanceof AppError ? error.message.slice(0, 500) : 'Retest Map could not read the case. No test was evaluated.',
      ['Do not treat this as a pass. Try again, or open the case in Retest Map.'],
    );
  }
}
