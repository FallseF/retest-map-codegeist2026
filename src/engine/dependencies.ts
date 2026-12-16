import type { ComponentNode, RevisionPair } from './types';

export type ClosureResult =
  | { status: 'ok'; componentIds: string[] }
  | { status: 'cycle'; cycle: string[] }
  | { status: 'missing'; missingId: string; requiredBy: string | null };

export type ComponentIndex = ReadonlyMap<string, ComponentNode>;

export function indexComponents(components: readonly ComponentNode[]): ComponentIndex {
  return new Map(components.map((component) => [component.id, component]));
}

/**
 * Collects every component reachable from `rootIds`, sorted by id.
 * A cycle outranks a missing reference: with a cycle present no order of work is valid,
 * whatever else is wrong with the graph.
 */
export function resolveDependencyClosure(
  rootIds: readonly string[],
  components: ComponentIndex,
): ClosureResult {
  const finished = new Set<string>();
  const trail: string[] = [];
  let missing: { missingId: string; requiredBy: string | null } | null = null;

  const visit = (id: string): string[] | null => {
    const openAt = trail.indexOf(id);
    if (openAt >= 0) return [...trail.slice(openAt), id];
    if (finished.has(id)) return null;

    const component = components.get(id);
    if (!component) {
      missing ??= { missingId: id, requiredBy: trail.at(-1) ?? null };
      return null;
    }

    trail.push(id);
    for (const dependency of [...component.dependsOn].sort()) {
      const cycle = visit(dependency);
      if (cycle) return cycle;
    }
    trail.pop();
    finished.add(id);
    return null;
  };

  for (const id of [...rootIds].sort()) {
    const cycle = visit(id);
    if (cycle) return { status: 'cycle', cycle };
  }
  if (missing) return { status: 'missing', ...(missing as { missingId: string; requiredBy: string | null }) };
  return { status: 'ok', componentIds: [...finished].sort() };
}

/** Pairs each component with the revision in force once the change is applied. */
export function takeSnapshot(
  componentIds: readonly string[],
  components: ComponentIndex,
  change?: { componentId: string; targetRevision: string },
): RevisionPair[] {
  return [...componentIds].sort().map((componentId) => ({
    componentId,
    revision:
      change?.componentId === componentId
        ? change.targetRevision
        : (components.get(componentId)?.currentRevision ?? ''),
  }));
}

/** Shortest dependency chain from a test down to `targetId`, returned cause first. */
export function findPathToTest(
  rootIds: readonly string[],
  targetId: string,
  components: ComponentIndex,
): string[] {
  const queue = [...rootIds].sort().map((id) => [id]);
  const seen = new Set<string>();
  for (let path = queue.shift(); path; path = queue.shift()) {
    const last = path.at(-1) as string;
    if (last === targetId) return path.reverse();
    if (seen.has(last)) continue;
    seen.add(last);
    for (const next of [...(components.get(last)?.dependsOn ?? [])].sort()) queue.push([...path, next]);
  }
  return [targetId];
}
