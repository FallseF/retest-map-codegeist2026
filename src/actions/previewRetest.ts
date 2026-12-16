import { evaluateRetest, type CaseRecord, type RetestEvaluation, type TestEvaluation } from '../engine';
import { AppError } from '../errors';
import { readJiraFacts } from '../service/jiraFacts';
import { resolveChange, resolveComponent } from '../service/resolveChange';
import { CaseStore } from '../storage/caseStore';

const MAX_PAYLOAD_BYTES = 18_000;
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
  tests: PreviewTest[];
  notes: string[];
}

export interface PreviewGuidance {
  status: 'needs_input' | 'no_case';
  verdictSummary: string;
  tests: [];
  notes: string[];
  options?: {
    cases?: Array<{ caseId: string; title: string }>;
    components?: Array<{ componentId: string; name: string; currentRevision: string; candidateRevisions: string[] }>;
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
  const kept = [...result.tests].sort((a, b) => priority[a.verdict] - priority[b.verdict]);
  const total = kept.length;
  const shorten = (): PreviewSuccess => ({
    ...result,
    tests: kept,
    notes: [
      ...result.notes,
      `${total - kept.length} of ${total} tests are left out of this answer to keep it short. The counts cover all of them. ${OPEN_APP} for the full list.`,
    ],
  });
  do kept.pop();
  while (kept.length > 0 && byteLength(shorten()) > MAX_PAYLOAD_BYTES);
  return shorten();
}

function listComponents(caseRecord: CaseRecord): NonNullable<PreviewGuidance['options']> {
  return {
    components: caseRecord.components.map(({ id, name, currentRevision, candidateRevisions }) => ({
      componentId: id,
      name,
      currentRevision,
      candidateRevisions,
    })),
  };
}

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
    return {
      status: 'needs_input',
      verdictSummary: `No case "${askedCaseId}" exists for your account.`,
      tests: [],
      notes: ['Choose one of the listed cases. Cases that belong to other people are never shown.'],
      options: { cases: index.cases.map(({ id, title }) => ({ caseId: id, title })) },
    };
  }

  const component = resolveComponent(caseRecord, textOf(input.componentId));
  if (!component) {
    const typed = textOf(input.componentId);
    return {
      status: 'needs_input',
      verdictSummary: typed
        ? `"${typed}" is not a component of ${caseRecord.id}.`
        : 'Name the component that changes.',
      tests: [],
      notes: ['Choose one of the listed components. Nothing was evaluated.'],
      options: listComponents(caseRecord),
    };
  }
  const targetRevision = textOf(input.targetRevision);
  if (!targetRevision || targetRevision.length > 40) {
    return {
      status: 'needs_input',
      verdictSummary: `Name the revision ${component.name} changes to. It is at ${component.currentRevision} now.`,
      tests: [],
      notes: ['Nothing was evaluated.'],
      options: listComponents(caseRecord),
    };
  }

  const facts = await readJiraFacts(caseRecord);
  const evaluation = evaluateRetest(caseRecord, resolveChange(component, targetRevision), facts);
  return fitToLimit({
    status: 'ok',
    caseId: caseRecord.id,
    caseTitle: caseRecord.title,
    dataSource: caseRecord.kind,
    change: evaluation.change,
    verdictSummary: `${evaluation.headline} Rerun ${evaluation.counts.rerun}, reusable ${evaluation.counts.reusable}, unknown ${evaluation.counts.unknown}.`,
    counts: evaluation.counts,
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
    return {
      status: 'needs_input',
      verdictSummary: error instanceof AppError ? error.message : 'Retest Map could not read the case. No test was evaluated.',
      tests: [],
      notes: ['Do not treat this as a pass. Try again, or open the case in Retest Map.'],
    };
  }
}
