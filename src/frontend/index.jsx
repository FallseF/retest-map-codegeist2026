import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ForgeReconciler, {
  Box, Button, ButtonGroup, EmptyState, Heading, HelperMessage, Inline, Label, Lozenge, Modal, ModalBody,
  ModalFooter, ModalHeader, ModalTitle, ModalTransition, SectionMessage, Select, Spinner, Stack, Tab, TabList, TabPanel,
  Tabs, Text, Textfield, xcss,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';
import { evaluateRetest } from '../engine';
import { ChangeControls, SummaryStrip } from './ChangePanel';
import { DetailPanel } from './DetailPanel';
import { EditPanel } from './EditPanel';
import { ImpactTable } from './ImpactTable';
import { JiraPanel } from './JiraPanel';
import { RovoPanel } from './RovoPanel';
import { rovoPrompt } from './shared';

const DEMO_CASE_ID = 'ECO-104';
// Side by side on a normal Jira page. The minimum widths push the details below the table when space is short.
const tableColumn = xcss({ width: '60%', minWidth: '680px', flexGrow: '2' });
const detailColumn = xcss({ width: '34%', minWidth: '340px', flexGrow: '1' });
const tabContent = xcss({ width: '100%', paddingBlock: 'space.200' });
const DEMO_PITCH = 'Change one fixture and see which passing tests still count, and why.';

/** @returns {Promise<any>} `{ ok: true, data }` or `{ ok: false, error }`, as built by the resolver. */
const callResolver = (name, payload) => invoke(name, payload);

/** Keeps the selected change if it still makes sense for the case, else starts at today's revisions. */
const settleChange = (record, change, isSameCase) => {
  const component = record.components.find((candidate) => candidate.id === change?.componentId);
  if (isSameCase && component) return change;
  const first = record.components[0];
  return first ? { componentId: first.id, targetRevision: first.currentRevision } : null;
};

const NewCaseModal = ({ busy, onCreate, onClose }) => {
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  return (
    <Modal onClose={onClose}>
      <ModalHeader><ModalTitle>New live case</ModalTitle></ModalHeader>
      <ModalBody>
        <Stack space="space.200">
          <Stack>
            <Label labelFor="case-title">What is changing?</Label>
            <Textfield id="case-title" placeholder="e.g. Camera mount redesign" maxLength={120} onChange={(event) => setTitle(event.target.value)} />
          </Stack>
          <Stack>
            <Label labelFor="case-subject">Product or bench (optional)</Label>
            <Textfield id="case-subject" maxLength={120} onChange={(event) => setSubject(event.target.value)} />
            <HelperMessage>The case starts empty. Only you can see it.</HelperMessage>
          </Stack>
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onClose}>Cancel</Button>
        <Button appearance="primary" isDisabled={busy || !title.trim()} onClick={() => onCreate({ title, subject })}>Create</Button>
      </ModalFooter>
    </Modal>
  );
};

const App = () => {
  const [view, setView] = useState(null);
  const [change, setChange] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [rovoEnabled, setRovoEnabled] = useState(false);
  const [dialog, setDialog] = useState(null);

  const request = useCallback(async (name, payload = {}) => {
    setBusy(true);
    setProblem(null);
    try {
      const response = await callResolver(name, payload);
      if (response?.ok) return response.data;
      setProblem(response?.error ?? { message: 'The app did not answer. Reload the page.' });
      return null;
    } catch {
      setProblem({ message: 'The app could not be reached. Reload the page and try again.' });
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const shownCaseId = useRef(null);
  const show = useCallback((next) => {
    const isSameCase = shownCaseId.current === (next.case?.id ?? null);
    shownCaseId.current = next.case?.id ?? null;
    setView(next);
    setChange((current) => (next.case ? settleChange(next.case, current, isSameCase) : null));
    if (!isSameCase) setSelectedId(null);
  }, []);

  /** Runs a step that returns the new page state. Resolves to true when it succeeded. */
  const run = useCallback(async (name, payload = {}) => {
    const next = await request(name, payload);
    if (next) show(next);
    return Boolean(next);
  }, [request, show]);

  useEffect(() => {
    run('open');
    rovo.isEnabled().then((enabled) => setRovoEnabled(Boolean(enabled)), () => setRovoEnabled(false));
  }, [run]);

  const record = view?.case ?? null;
  const jira = view?.jira ?? null;

  const evaluation = useMemo(() => {
    if (!record || !change || !record.components.some((component) => component.id === change.componentId)) return null;
    return evaluateRetest(record, change, { unreadableIssueIds: jira?.unreadableIssueIds ?? [] });
  }, [record, change, jira]);

  const callOnCase = async (name, payload) => {
    const succeeded = await run(name, { ...payload, caseId: record.id, version: record.version });
    if (!succeeded) {
      // A stale tab must not keep showing old results next to the error.
      const latest = await callResolver('open', {}).catch(() => null);
      if (latest?.ok) show(latest.data);
    }
    return succeeded;
  };

  const loadDemo = async () => {
    if (await run('loadDemo')) setSelectedId('bend-displacement');
  };
  const resetDemo = async () => {
    if (await run('resetDemo')) {
      setChange({ componentId: 'fixture', targetRevision: 'F1' });
      setSelectedId('bend-displacement');
    }
  };
  const recordResult = (testId, result, note) => {
    setSelectedId(testId);
    return callOnCase('recordEvidence', { testId, result, note, ...change });
  };
  const askRovo = () =>
    rovo
      .open({
        type: 'forge',
        agentKey: 'retest-agent',
        agentName: 'Retest Reviewer',
        prompt: rovoPrompt(record.id, evaluation.change),
      })
      .catch(() => setProblem({ message: 'Rovo Chat could not be opened. Open it from the top bar and choose Retest Reviewer.' }));

  if (!view) {
    if (problem) {
      return (
        <SectionMessage appearance="error" title="Retest Map could not load">
          <Text>{problem.message}</Text>
          <Button onClick={() => run('open')}>Try again</Button>
        </SectionMessage>
      );
    }
    return <Inline alignInline="center"><Spinner size="large" label="Loading your retest cases" /></Inline>;
  }

  const demoLoaded = view.cases.some((entry) => entry.id === DEMO_CASE_ID);
  const selected =
    evaluation?.tests.find((test) => test.testId === selectedId) ??
    evaluation?.tests.find((test) => test.verdict !== 'Reusable') ??
    evaluation?.tests[0];

  return (
    <Stack space="space.300">
      <Inline spread="space-between" alignBlock="start" shouldWrap rowSpace="space.100">
        <Stack space="space.050">
          <Inline space="space.100" alignBlock="center">
            <Heading as="h1" size="large">Retest Map</Heading>
            {record && (
              <Lozenge appearance={record.kind === 'sample' ? 'new' : 'success'}>
                {record.kind === 'sample' ? 'Sample' : 'Live'}
              </Lozenge>
            )}
          </Inline>
          <Text color="color.text.subtle">
            {record ? [record.title, record.subject].filter(Boolean).join(' · ') : DEMO_PITCH}
          </Text>
        </Stack>
        <Inline space="space.100" alignBlock="center" shouldWrap rowSpace="space.100">
          {view.cases.length > 1 && (
            <Box xcss={xcss({ width: '240px' })}>
              <Select
                inputId="case-picker"
                placeholder="Open a case"
                options={view.cases.map(({ id, title }) => ({ value: id, label: title }))}
                value={record ? { value: record.id, label: record.title } : null}
                onChange={(option) => run('selectCase', { caseId: option.value })}
              />
            </Box>
          )}
          {record && (
            <ButtonGroup label="Case actions">
              {rovoEnabled && evaluation && <Button onClick={askRovo}>Ask Rovo</Button>}
              {record.kind === 'sample'
                ? <Button isDisabled={busy} onClick={resetDemo}>Reset Demo</Button>
                : <Button isDisabled={busy} onClick={loadDemo}>{demoLoaded ? 'Open Demo Scenario' : 'Load Realistic Demo Scenario'}</Button>}
              <Button isDisabled={busy} onClick={() => setDialog('newCase')}>New Live Case</Button>
              {record.kind === 'live' && (
                <Button appearance="subtle" isDisabled={busy} onClick={() => setDialog('deleteCase')}>Delete case</Button>
              )}
            </ButtonGroup>
          )}
        </Inline>
      </Inline>

      {problem && (
        <SectionMessage appearance="error" title="That did not work"><Text>{problem.message}</Text></SectionMessage>
      )}
      {!problem && view.message && <SectionMessage appearance="success"><Text>{view.message}</Text></SectionMessage>}

      {!record && (
        <Stack space="space.200" alignInline="center">
          <EmptyState
            header="Which passing tests still count after a change?"
            description="Load four passing tests from a soft-actuator bench, then upgrade the fixture they were measured with. The sample needs no project and changes nothing in Jira."
            width="wide"
          />
          {/* Kept outside EmptyState: buttons passed as props are not reconciled like ordinary children. */}
          <ButtonGroup label="Get started">
            <Button appearance="primary" isDisabled={busy} onClick={loadDemo}>Load Realistic Demo Scenario</Button>
            <Button isDisabled={busy} onClick={() => setDialog('newCase')}>New Live Case</Button>
          </ButtonGroup>
        </Stack>
      )}

      {record && evaluation && (
        <Stack space="space.300">
          <ChangeControls record={record} change={change} onChange={setChange} />
          <SummaryStrip evaluation={evaluation} />
          <Inline space="space.300" rowSpace="space.300" alignBlock="start" grow="fill" shouldWrap>
            <Box xcss={tableColumn}>
              <ImpactTable
                record={record}
                evaluation={evaluation}
                jira={jira}
                selectedId={selected?.testId}
                busy={busy}
                onSelect={setSelectedId}
                onRecord={recordResult}
              />
            </Box>
            {selected && (
              <Box xcss={detailColumn}>
                <DetailPanel
                  key={selected.testId}
                  record={record}
                  evaluation={evaluation}
                  test={selected}
                  busy={busy}
                  onRecord={recordResult}
                  onAcceptProcedure={(testId, procedureRevision) => callOnCase('acceptProcedure', { testId, procedureRevision })}
                />
              </Box>
            )}
          </Inline>
        </Stack>
      )}

      {record && !evaluation && (
        <SectionMessage appearance="information" title="Describe what your tests depend on">
          <Text>1. Add the components that can change, each with its current revision.</Text>
          <Text>2. Add the tests and choose the components they use.</Text>
          <Text>3. Record the results you already have. Then pick a change and compare.</Text>
        </SectionMessage>
      )}

      {record && (
        <Tabs id="case-tabs">
          <TabList>
            <Tab>Components and tests</Tab>
            <Tab>Jira work items</Tab>
            {evaluation && <Tab>Rovo and MCP</Tab>}
          </TabList>
          <TabPanel>
            <Box xcss={tabContent}><EditPanel record={record} busy={busy} call={callOnCase} /></Box>
          </TabPanel>
          <TabPanel>
            <Box xcss={tabContent}>
              <JiraPanel key={record.id} record={record} jira={jira} busy={busy} call={callOnCase} ask={request} />
            </Box>
          </TabPanel>
          {evaluation && (
            <TabPanel>
              <Box xcss={tabContent}>
                <RovoPanel
                  record={record}
                  evaluation={evaluation}
                  busy={busy}
                  rovoEnabled={rovoEnabled}
                  onAskRovo={askRovo}
                  ask={request}
                />
              </Box>
            </TabPanel>
          )}
        </Tabs>
      )}

      <ModalTransition>
        {dialog === 'newCase' && (
          <NewCaseModal
            busy={busy}
            onClose={() => setDialog(null)}
            onCreate={async (values) => {
              if (await run('createCase', values)) setDialog(null);
            }}
          />
        )}
        {dialog === 'deleteCase' && record && (
          <Modal onClose={() => setDialog(null)}>
            <ModalHeader><ModalTitle>Delete this case?</ModalTitle></ModalHeader>
            <ModalBody><Text>{record.title} and its recorded results are deleted. Linked Jira work items are not touched.</Text></ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setDialog(null)}>Cancel</Button>
              <Button
                appearance="danger"
                isDisabled={busy}
                onClick={async () => {
                  if (await run('deleteCase', { caseId: record.id })) setDialog(null);
                }}
              >
                Delete
              </Button>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
};

ForgeReconciler.render(<App />);
