import { describe, expect, it } from 'vitest';
import { forge } from './support/fakeForge';
import { ALICE, BOB, callOk } from './support/invoke';
import { Page } from './support/page';

const IMPACT = 'Effect of the change on each test';

const loadDemo = async (options?: { rovoEnabled: boolean }): Promise<Page> => {
  const page = await Page.open(ALICE, options);
  await page.click('Load Realistic Demo Scenario');
  return page;
};

describe('judge journey', () => {
  it('goes from an empty site to 4 -> 2 -> 1 in four clicks', async () => {
    const page = await Page.open(ALICE);
    expect(page.all('EmptyState')).toHaveLength(1);

    await page.click('Load Realistic Demo Scenario');
    expect(page.text()).toContain('Sample');
    expect(page.verdicts()).toEqual(['REUSABLE', 'REUSABLE', 'REUSABLE', 'REUSABLE']);

    await page.click('F1 -> F2');
    expect(page.verdicts()).toEqual(['RERUN', 'RERUN', 'REUSABLE', 'REUSABLE']);
    expect(page.text()).toContain('Fixture: F1 -> F2 — 2 of 4 passing tests invalidated');
    expect(page.text()).toContain('Fixture (F1 -> F2) Bend Measurement Rig (R1) Bend Displacement Test');

    await page.click('Record Pass under F2', page.row(IMPACT, 'Bend Displacement Test'));
    expect(page.verdicts()).toEqual(['REUSABLE', 'RERUN', 'REUSABLE', 'REUSABLE']);
    expect(page.text()).toContain('1 of 4 passing tests invalidated');

    await page.click('Reset Demo');
    expect(page.verdicts()).toEqual(['REUSABLE', 'REUSABLE', 'REUSABLE', 'REUSABLE']);
  });

  it('recalculates a what-if without calling the server', async () => {
    const page = await loadDemo();
    const before = page.invocations.length;
    expect(before).toBeGreaterThan(0);
    await page.choose('change-component', { value: 'camera' });
    await page.click('C1 -> C2');
    expect(page.verdicts()).toEqual(['REUSABLE', 'REUSABLE', 'REUSABLE', 'RERUN']);
    expect(page.invocations).toHaveLength(before);
  });

  it('explains why an unrelated test stays reusable', async () => {
    const page = await loadDemo();
    await page.click('F1 -> F2');
    await page.click('Inspect', page.row(IMPACT, 'Visual Inspection'));
    expect(page.text()).toContain('This test does not depend on Fixture. Its Pass still matches every revision it relies on.');
  });

  it('records a Fail with a note and keeps the test on the rerun list', async () => {
    const page = await loadDemo();
    await page.click('F1 -> F2');
    await page.click('Record Pass under F2', page.row(IMPACT, 'Bend Displacement Test'));
    await page.type('evidence-note', '9.1 mm, below the limit');
    await page.click('Record New Fail');
    expect(page.verdicts()[0]).toBe('RERUN');
    expect(page.text()).toContain('LATEST_FAILED');
    expect(page.text()).toContain('9.1 mm, below the limit');
  });

  it('tries a revision nobody registered', async () => {
    const page = await loadDemo();
    await page.type('custom-revision', 'F9');
    await page.click('Try');
    expect(page.verdicts().filter((verdict) => verdict === 'RERUN')).toHaveLength(2);
    expect(page.text()).toContain('F9 is not a registered revision of Fixture');
  });
});

describe('Rovo', () => {
  it('opens the agent with the selected change', async () => {
    const page = await loadDemo();
    await page.click('F1 -> F2');
    await page.click('Ask Rovo');
    expect(page.rovoCalls).toEqual([{
      agentKey: 'retest-agent',
      agentName: 'Retest Reviewer',
      prompt: 'In Retest Map case ECO-104, which tests must I rerun if Fixture changes to F2? Explain the dependency path for each one.',
    }]);
  });

  it('has one button, which waits until a change is selected', async () => {
    const page = await loadDemo();
    expect(page.all('Button').filter((node) => page.text(node) === 'Ask Rovo')).toHaveLength(1);
    expect(page.button('Ask Rovo').props.isDisabled).toBe(true);
    expect(page.text()).toContain('Select a target revision (for example, F1 -> F2) to ask Rovo about a change.');
    expect(page.text()).not.toContain('if Fixture changes to F1?');
    await page.click('F1 -> F2');
    expect(page.button('Ask Rovo').props.isDisabled).toBe(false);
    expect(page.text()).not.toContain('to ask Rovo about a change.');
    await page.click('F1 (current)');
    expect(page.button('Ask Rovo').props.isDisabled).toBe(true);
  });

  it('says next to the button how to reach the agent from the top bar', async () => {
    const page = await loadDemo();
    expect(page.text()).toContain('Ask Rovo If Rovo Chat does not open from this page, click Open Rovo Chat in the top bar -> Menu -> View all agents -> All agents -> Retest Reviewer.');
  });

  it('hides the button where Rovo is off', async () => {
    const page = await loadDemo({ rovoEnabled: false });
    expect(() => page.button('Ask Rovo')).toThrow();
    expect(page.text()).toContain('Rovo is not available on this site');
  });

  it('shows the output of the shared action for the selected change only', async () => {
    const page = await loadDemo();
    await page.click('F1 -> F2');
    await page.click('Run preview-retest');
    const output = (): string[] => page.all('CodeBlock').map((node) => node.props.text).filter((text) => text.startsWith('{'));
    expect(JSON.parse(output()[0]!).counts).toEqual({ total: 4, rerun: 2, reusable: 2, unknown: 0 });
    await page.click('F1 (current)');
    expect(output()).toEqual([]);
  });
});

describe('live case', () => {
  it('is built through the forms, from an empty case to a first verdict', async () => {
    const page = await Page.open(ALICE);
    await page.click('New Live Case');
    await page.type('case-title', 'Camera mount redesign');
    await page.click('Create');
    expect(page.text()).toContain('Live');
    expect(page.text()).toContain('Describe what your tests depend on');

    await page.click('Add component');
    await page.type('component-name', 'Mount');
    await page.type('component-revision', 'M1');
    await page.type('component-candidates', 'M2, M3');
    await page.click('Save');
    expect(page.all('Modal')).toEqual([]);

    await page.click('Add test');
    await page.type('test-name', 'Focus Test');
    await page.choose('test-depends', [{ value: 'mount' }]);
    await page.click('Save');
    expect(page.verdicts()).toEqual(['UNKNOWN']);

    await page.click('Record Pass under M1');
    expect(page.verdicts()).toEqual(['REUSABLE']);
    await page.click('M1 -> M3');
    expect(page.verdicts()).toEqual(['RERUN']);
  });

  it('shows a rejected edit inside the page and keeps the dialog open', async () => {
    const page = await loadDemo();
    await page.click('Add component');
    await page.type('component-name', 'Fixture');
    await page.type('component-revision', 'Z1');
    await page.click('Save');
    expect(page.all('Modal')).toHaveLength(1);
    expect(page.text()).toContain('"Fixture" already exists in this case.');
  });

  it('refreshes after a conflict with another tab', async () => {
    const page = await loadDemo();
    await page.click('F1 -> F2');
    const { case: record } = await callOk(ALICE, 'open');
    await callOk(ALICE, 'recordEvidence', { caseId: record.id, version: record.version, testId: 'cyclic-fatigue', result: 'Pass', componentId: 'fixture', targetRevision: 'F2' });
    await page.click('Record Pass under F2', page.row(IMPACT, 'Bend Displacement Test'));
    expect(page.text()).toContain('changed in another tab');
    expect(page.verdicts()).toEqual(['RERUN', 'REUSABLE', 'REUSABLE', 'REUSABLE']);
  });
});

describe('Jira panel', () => {
  it('creates sample work items, finds them as related, and cleans up', async () => {
    const page = await loadDemo();
    await page.click('Create sample Jira work items...');
    await page.choose('sample-project', { value: '20001' });
    await page.click('Create');
    expect(page.text()).toContain('Created 5 work items.');
    expect(page.row(IMPACT, 'Bend Displacement Test LAB-2 To Do')).toBeDefined();

    await page.click('Find related work items');
    expect(page.text()).toContain('Source: Jira issue links');
    expect(page.text()).toContain('is blocked by Registered');

    await page.click('Delete sample Jira work items');
    expect(page.text()).toContain('Deleted 5.');
    expect(forge.issues.size).toBe(0);
  });

  it('marks a work item that became unreadable and shows the test as Unknown', async () => {
    const issue = forge.addIssue({ key: 'LAB-7' });
    await callOk(ALICE, 'loadDemo');
    await callOk(ALICE, 'linkIssue', { caseId: 'ECO-104', testId: 'visual-inspection', issueKey: 'LAB-7' });
    issue.visibleTo = [BOB];
    const page = await Page.open(ALICE);
    expect(page.verdicts()).toEqual(['REUSABLE', 'REUSABLE', 'REUSABLE', 'UNKNOWN']);
    expect(page.text()).toContain('Not readable');
  });
});
