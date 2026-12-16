import { vi } from 'vitest';
import { handler, previewRetest } from '../../src/index';
import type { PreviewInput, PreviewResult } from '../../src/actions/previewRetest';
import { planSampleIssues, type CaseRecord } from '../../src/engine';
import { forge } from './fakeForge';

export const ALICE = '712020:aaaaaaaa-0000-4000-8000-000000000001';
export const BOB = '712020:bbbbbbbb-0000-4000-8000-000000000002';

/** The second argument Forge passes to every function. */
const runtimeContext = (accountId: string | undefined): object => ({
  installContext: 'ari:cloud:jira::site/11111111-2222-3333-4444-555555555555',
  ...(accountId ? { principal: { accountId } } : {}),
});

export interface Answer {
  ok: boolean;
  data?: any;
  error?: { code: string; message: string };
}

/** Calls a resolver the way `invoke()` from the page does. */
export async function call(accountId: string | undefined, functionKey: string, payload: object = {}): Promise<Answer> {
  forge.currentUser = accountId ?? '';
  return (await handler(
    { call: { functionKey, payload }, context: { cloudId: 'from-page', accountId: 'spoofed-by-page' } } as never,
    runtimeContext(accountId) as never,
  )) as Answer;
}

export async function callOk(accountId: string, functionKey: string, payload: object = {}): Promise<any> {
  const answer = await call(accountId, functionKey, payload);
  if (!answer.ok) throw new Error(`${functionKey}: ${answer.error?.code} ${answer.error?.message}`);
  return answer.data;
}

/** Calls the action the way the Rovo agent, the skill and the MCP server do. */
export async function callAction(accountId: string | undefined, input: PreviewInput & object): Promise<PreviewResult> {
  forge.currentUser = accountId ?? '';
  return previewRetest(input, runtimeContext(accountId));
}

/**
 * Loads the app a second time, with its own in-process state but the same storage and Jira.
 * This is how two simultaneous Forge invocations for one user relate to each other.
 */
export async function secondProcess(): Promise<typeof call> {
  vi.resetModules();
  const fresh = await import('../../src/index');
  return async (accountId, functionKey, payload = {}) => {
    forge.currentUser = accountId ?? '';
    return (await fresh.handler(
      { call: { functionKey, payload }, context: {} } as never,
      runtimeContext(accountId) as never,
    )) as Answer;
  };
}

export const openCase = async (accountId: string): Promise<CaseRecord> => (await callOk(accountId, 'open')).case;

/** What the page sends along when the user creates or deletes sample work items in the state shown. */
export const planShown = (record: CaseRecord): object => ({ version: record.version, projectId: '20001', testIds: planSampleIssues(record).map((target) => target.testId) });
export const listShown = (record: CaseRecord): object => ({ version: record.version, issueKeys: record.createdIssues.map((issue) => issue.key) });
export const tryCreateSamples = async (accountId: string): Promise<Answer> => call(accountId, 'createSampleIssues', planShown(await openCase(accountId)));
export const createSamples = async (accountId: string): Promise<any> => callOk(accountId, 'createSampleIssues', planShown(await openCase(accountId)));
export const deleteSamples = async (accountId: string): Promise<any> => callOk(accountId, 'deleteSampleIssues', listShown(await openCase(accountId)));
