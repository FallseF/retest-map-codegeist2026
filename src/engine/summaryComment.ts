import { verdictSummary } from './evaluate';
import type { CaseRecord, RetestEvaluation, TestEvaluation, TestVerdict } from './types';

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; items: string[] };

/** A node of the Atlassian Document Format. */
export interface AdfNode {
  type: string;
  version?: number;
  attrs?: Record<string, number>;
  content?: AdfNode[];
  text?: string;
}

export interface SummaryComment {
  /** Every line of the comment, as the page shows it before posting. */
  text: string;
  document: AdfNode;
}

/**
 * Jira rejects comments above 32,767 characters. The whole document is measured, markup
 * included, so the limit holds however Jira counts.
 */
export const MAX_DOCUMENT_LENGTH = 30_000;

/** Most urgent first. If the comment gets too long, tests are left out from the end. */
const ORDER: readonly TestVerdict[] = ['Rerun', 'Unknown', 'Reusable'];

const describeTest = ({ testName, reasonCode, causalPath, evidenceId }: TestEvaluation): string =>
  `${testName}: ${reasonCode}. Path: ${causalPath.join(' -> ')}. Evidence: ${evidenceId ?? 'none'}.`;

function layOut(record: CaseRecord, evaluation: RetestEvaluation, shown: readonly TestEvaluation[]): Block[] {
  const { change, counts } = evaluation;
  const totals: Record<TestVerdict, number> = { Rerun: counts.rerun, Unknown: counts.unknown, Reusable: counts.reusable };
  const left = evaluation.tests.length - shown.length;
  const notes = [
    ...evaluation.notes,
    ...(left > 0 ? [`${left} of ${evaluation.tests.length} tests are left out to keep this comment short. The counts cover all of them.`] : []),
  ];
  return [
    { type: 'heading', level: 3, text: 'Retest summary' },
    ...(record.kind === 'sample'
      ? [{ type: 'paragraph', text: 'Synthetic sample data from the Retest Map demo. These are not real test results.' } as const]
      : []),
    { type: 'paragraph', text: `Case: ${record.title} (${record.id})` },
    {
      type: 'paragraph',
      text: `Change: ${change.componentName} ${change.isBaseline ? `stays at ${change.toRevision}` : `${change.fromRevision} -> ${change.toRevision}`}`,
    },
    { type: 'paragraph', text: verdictSummary(evaluation) },
    ...ORDER.flatMap((verdict): Block[] => {
      const tests = shown.filter((test) => test.verdict === verdict);
      if (tests.length === 0) return [];
      return [
        { type: 'heading', level: 4, text: `${verdict} (${totals[verdict]})` },
        { type: 'list', items: tests.map(describeTest) },
      ];
    }),
    ...(notes.length > 0 ? [{ type: 'heading', level: 4, text: 'Notes' } as const, { type: 'list', items: notes } as const] : []),
    {
      type: 'paragraph',
      text: 'Posted from Retest Map. It covers only the dependencies registered there and does not approve a change or a release.',
    },
  ];
}

const paragraph = (text: string): AdfNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });

function toAdf(block: Block): AdfNode {
  if (block.type === 'list') {
    return { type: 'bulletList', content: block.items.map((item) => ({ type: 'listItem', content: [paragraph(item)] })) };
  }
  if (block.type === 'heading') {
    return { type: 'heading', attrs: { level: block.level }, content: [{ type: 'text', text: block.text }] };
  }
  return paragraph(block.text);
}

const toText = (block: Block): string => (block.type === 'list' ? block.items.map((item) => `- ${item}`).join('\n') : block.text);

/**
 * Writes the result of one what-if as a Jira comment. Pure, so the page can show exactly what
 * the resolver would post. Notes typed with a result are left out: they were entered for one
 * person's case, and everyone who sees the work item can read the comment.
 */
export function buildSummaryComment(record: CaseRecord, evaluation: RetestEvaluation): SummaryComment {
  const shown = ORDER.flatMap((verdict) => evaluation.tests.filter((test) => test.verdict === verdict));
  for (;;) {
    const blocks = layOut(record, evaluation, shown);
    const document: AdfNode = { type: 'doc', version: 1, content: blocks.map(toAdf) };
    if (shown.length === 0 || JSON.stringify(document).length <= MAX_DOCUMENT_LENGTH) {
      return { text: blocks.map(toText).join('\n'), document };
    }
    shown.pop();
  }
}
