import type { CaseRecord, ComponentNode } from './types';

export const MAX_REVISION_LENGTH = 40;

const fold = (text: string): string => text.trim().toLowerCase().replace(/[\s_]+/g, '-');

export type ComponentMatch =
  | { status: 'ok'; component: ComponentNode }
  | { status: 'ambiguous'; matches: ComponentNode[] }
  | { status: 'none' };

/** Matches what a person or a language model typed ("Fixture", "bend rig") to a registered component. */
export function resolveComponent(caseRecord: CaseRecord, typed: string): ComponentMatch {
  const wanted = fold(typed);
  if (!wanted) return { status: 'none' };
  const exact = caseRecord.components.find((component) => component.id === typed.trim());
  if (exact) return { status: 'ok', component: exact };
  const matches = caseRecord.components.filter(
    (component) => fold(component.id) === wanted || fold(component.name) === wanted,
  );
  if (matches.length > 1) return { status: 'ambiguous', matches };
  return matches[0] ? { status: 'ok', component: matches[0] } : { status: 'none' };
}

export type RevisionMatch =
  | { status: 'ok'; revision: string }
  | { status: 'ambiguous'; candidates: string[] }
  | { status: 'invalid' };

/**
 * The only place that turns a typed revision into the one that is evaluated or recorded.
 * The page, saved results and the preview-retest action all call it, so they cannot disagree.
 * A revision that is not registered is kept as typed: it can be evaluated, but is never
 * mistaken for a known one.
 */
export function resolveRevision(component: ComponentNode, typed: string): RevisionMatch {
  const revision = typed.trim();
  if (!revision || revision.length > MAX_REVISION_LENGTH) return { status: 'invalid' };
  const known = [...new Set([component.currentRevision, ...component.candidateRevisions])];
  if (known.includes(revision)) return { status: 'ok', revision };
  const candidates = known.filter((candidate) => candidate.toLowerCase() === revision.toLowerCase());
  if (candidates.length > 1) return { status: 'ambiguous', candidates };
  return { status: 'ok', revision: candidates[0] ?? revision };
}
