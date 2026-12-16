import type { CaseRecord, Change, ComponentNode } from '../engine';

const fold = (text: string): string => text.trim().toLowerCase().replace(/[\s_]+/g, '-');

/**
 * Matches what a person or a language model typed ("Fixture", "f2") to registered values.
 * A revision that is not registered is kept as typed, so it can be evaluated but never
 * mistaken for a known one.
 */
export function resolveComponent(caseRecord: CaseRecord, typed: string): ComponentNode | undefined {
  const wanted = fold(typed);
  return (
    caseRecord.components.find((component) => component.id === typed) ??
    caseRecord.components.find((component) => fold(component.id) === wanted || fold(component.name) === wanted)
  );
}

export function resolveChange(component: ComponentNode, typedRevision: string): Change {
  const revision = typedRevision.trim();
  const known = [component.currentRevision, ...component.candidateRevisions];
  const match =
    known.find((candidate) => candidate === revision) ??
    known.find((candidate) => candidate.toLowerCase() === revision.toLowerCase());
  return { componentId: component.id, targetRevision: match ?? revision };
}
