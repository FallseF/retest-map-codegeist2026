import React, { useState } from 'react';
import {
  Box, Button, Heading, Inline, Label, Link, Lozenge, SectionMessage, Select, Stack, Text, Textfield, xcss,
} from '@forge/react';
import { markerOf, MAX_SAMPLE_ISSUES, planSampleIssues } from '../engine';
import { JiraCheckNotice, WorkItem } from './shared';
import { SummaryComment } from './SummaryComment';

const keyField = xcss({ width: '140px' });

const LinkRow = ({ id, title, issue, jira, busy, onLink, onUnlink }) => {
  const [key, setKey] = useState('');
  return (
    <Inline space="space.200" alignBlock="center" spread="space-between" shouldWrap>
      <Stack>
        <Text weight="medium">{title}</Text>
        <WorkItem issue={issue} jira={jira} />
      </Stack>
      {issue ? (
        <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={onUnlink}>Unlink</Button>
      ) : (
        <Inline space="space.100" alignBlock="end">
          <Box xcss={keyField}>
            <Label labelFor={`link-${id}`}>Work item key</Label>
            <Textfield id={`link-${id}`} placeholder="e.g. LAB-12" maxLength={60} onChange={(event) => setKey(event.target.value)} />
          </Box>
          <Button isDisabled={busy || !key.trim()} onClick={() => onLink(key)}>Link</Button>
        </Inline>
      )}
    </Inline>
  );
};

const countOf = (count) => `${count} work item${count === 1 ? '' : 's'}`;

/** Everything this app created, or may have created, and has not seen deleted. */
const TrackedWorkItems = ({ record, busy, call }) => {
  const unfinished = record.sampleOperation;
  const unverified = record.createdIssues.filter((issue) => issue.unverified);
  const keys = (issues) => issues.map((issue) => issue.key).join(', ');
  return (
    <Stack space="space.150">
      {unfinished && (
        <SectionMessage appearance="warning" title="Creating sample work items did not finish">
          <Stack space="space.100">
            <Text>{`Not confirmed: ${unfinished.targets.map((target) => target.name).join(', ')}.`}</Text>
            <Text>Jira may have created them, and its search can lag behind. Check again before you stop looking.</Text>
            <Text>{`Stop looking only if a search for "${markerOf(unfinished)}" in Jira does not show them. This app cannot delete them afterwards.`}</Text>
            <Inline space="space.100" shouldWrap rowSpace="space.100">
              <Button isDisabled={busy} onClick={() => call('reconcileSampleIssues')}>Check what was created</Button>
              <Button
                appearance="subtle"
                isDisabled={busy}
                onClick={() => call('dismissSampleOperation', { testIds: unfinished.targets.map((target) => target.testId) })}
              >
                {`Stop looking for ${unfinished.targets.length}`}
              </Button>
            </Inline>
          </Stack>
        </SectionMessage>
      )}
      {record.createdIssues.length > 0 && (
        <Inline space="space.200" alignBlock="center" shouldWrap>
          <Text>{`${countOf(record.createdIssues.length)} on the cleanup list: ${keys(record.createdIssues)}.`}</Text>
          <Button
            appearance="danger"
            isDisabled={busy}
            onClick={() => call('deleteSampleIssues', { issueKeys: record.createdIssues.map((issue) => issue.key) })}
          >
            {unverified.length > 0 ? 'Try deleting again' : 'Delete sample Jira work items'}
          </Button>
        </Inline>
      )}
      {unverified.length > 0 && (
        <SectionMessage appearance="warning" title={`Unverified (404 or not visible): ${unverified.length}`}>
          <Stack space="space.100">
            <Text>{`Jira answered 404 for ${keys(unverified)}: either deleted, or still there and hidden from you.`}</Text>
            <Text>Dismiss only what you know is gone. This app then stops tracking it and changes nothing in Jira.</Text>
            <Inline>
              <Button
                isDisabled={busy}
                onClick={() => call('dismissUnverifiedIssues', { issueIds: unverified.map((issue) => issue.id) })}
              >
                {`Dismiss ${unverified.length} unverified`}
              </Button>
            </Inline>
          </Stack>
        </SectionMessage>
      )}
    </Stack>
  );
};

const SampleWorkItems = ({ record, busy, call, ask }) => {
  const [projects, setProjects] = useState(null);
  const [project, setProject] = useState(null);
  const loadProjects = async () => {
    const data = await ask('listProjects');
    if (data) setProjects(data.projects);
  };
  if (record.sampleOperation || record.createdIssues.length > 0) return <TrackedWorkItems record={record} busy={busy} call={call} />;

  const planned = planSampleIssues(record);
  if (planned.length === 0) return <Text>The change and every test already have a work item. There is nothing to create.</Text>;
  if (planned.length > MAX_SAMPLE_ISSUES) {
    return (
      <Text>
        {`${planned.length} work items would be needed, and Jira accepts ${MAX_SAMPLE_ISSUES} at once. Remove tests or choose Reset Demo.`}
      </Text>
    );
  }
  const plan = (
    <Stack>
      <Text weight="medium">{`Creates ${countOf(planned.length)}:`}</Text>
      {planned.map(({ testId, name }) => <Text key={testId ?? 'change'}>{testId === null ? `The change: ${name}` : `Test: ${name}`}</Text>)}
      {planned.length < record.tests.length + 1 && (
        <Text size="small" color="color.text.subtle">Work items that are already linked stay as they are.</Text>
      )}
    </Stack>
  );
  if (!projects) {
    return (
      <Stack space="space.150">
        {plan}
        <Inline><Button isDisabled={busy} onClick={loadProjects}>Create sample Jira work items...</Button></Inline>
      </Stack>
    );
  }
  if (projects.length === 0) {
    return <Text>You cannot create work items in any project on this site. The demo works without them.</Text>;
  }
  return (
    <Stack space="space.150">
      {plan}
      <Inline space="space.100" alignBlock="end" shouldWrap>
        <Box xcss={xcss({ width: '280px' })}>
          <Label labelFor="sample-project">{`Create ${countOf(planned.length)} in`}</Label>
          <Select
            inputId="sample-project"
            placeholder="Choose a project"
            options={projects.map(({ id, key, name }) => ({ value: id, label: `${name} (${key})` }))}
            onChange={setProject}
          />
        </Box>
        <Button
          appearance="primary"
          isDisabled={busy || !project}
          onClick={() => call('createSampleIssues', { projectId: project.value, testIds: planned.map((target) => target.testId) })}
        >
          Create
        </Button>
      </Inline>
    </Stack>
  );
};

export const JiraPanel = ({ record, evaluation, jira, busy, call, ask, askOnCase }) => {
  const [found, setFound] = useState(null);
  // The list is only valid for the case version and the change it was looked up for.
  const signature = JSON.stringify([record.id, record.version, record.changeIssue?.key]);
  const related = found?.signature === signature ? found : null;
  const registered = new Set([record.changeIssue, ...record.tests.map((test) => test.issue)].filter(Boolean).map((issue) => issue.id));
  const findRelated = async () => {
    const result = await ask('findRelated', { caseId: record.id });
    setFound(result && { ...result, signature });
  };
  return (
    <Stack space="space.300">
      <JiraCheckNotice jira={jira} />

      <Stack space="space.150">
        <Heading as="h3" size="small">Linked work items</Heading>
        <Text color="color.text.subtle">
          Status is read live with your permissions. A Done status is not treated as a Pass; only recorded results count.
        </Text>
        <LinkRow
          key={`change-${record.changeIssue?.id}`}
          id="change"
          title="The change itself"
          issue={record.changeIssue}
          jira={jira}
          busy={busy}
          onLink={(issueKey) => call('linkIssue', { issueKey })}
          onUnlink={() => call('unlinkIssue')}
        />
        {record.tests.map((test) => (
          <LinkRow
            key={`${test.id}-${test.issue?.id}`}
            id={test.id}
            title={test.name}
            issue={test.issue}
            jira={jira}
            busy={busy}
            onLink={(issueKey) => call('linkIssue', { testId: test.id, issueKey })}
            onUnlink={() => call('unlinkIssue', { testId: test.id })}
          />
        ))}
      </Stack>

      {record.kind === 'sample' && (
        <Stack space="space.100">
          <Heading as="h3" size="small">Sample work items</Heading>
          <Text color="color.text.subtle">
            Optional. Adds a work item to the change and to each test that has none, in a project you choose. Only these can be deleted here.
          </Text>
          <SampleWorkItems record={record} busy={busy} call={call} ask={ask} />
        </Stack>
      )}

      <SummaryComment record={record} evaluation={evaluation} busy={busy} askOnCase={askOnCase} />

      <Stack space="space.100">
        <Heading as="h3" size="small">Tests you may have missed</Heading>
        <Text color="color.text.subtle">
          Lists the work items that are linked to the change in Jira. They affect no verdict until you register a test for them.
        </Text>
        <Inline><Button isDisabled={busy || !record.changeIssue} onClick={findRelated}>Find related work items</Button></Inline>
        {!record.changeIssue && <Text size="small">Link the change to a work item first.</Text>}
        {related && (
          <Stack space="space.100">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text>Source:</Text>
              <Lozenge appearance="inprogress">{related.source}</Lozenge>
            </Inline>
            {related.issues.length === 0 && <Text>The change has no linked work items yet. This does not prove that no test is missing.</Text>}
            {related.issues.map((issue) => (
              <Inline key={`${issue.id}-${issue.relation}`} space="space.100" alignBlock="center" shouldWrap>
                <Link href={`/browse/${issue.key}`} openNewTab>{issue.key}</Link>
                <Text>{issue.summary}</Text>
                <Text size="small" color="color.text.subtle">{issue.relation}</Text>
                <Lozenge appearance={registered.has(issue.id) ? 'success' : 'moved'}>
                  {registered.has(issue.id) ? 'Registered' : 'Not registered'}
                </Lozenge>
              </Inline>
            ))}
          </Stack>
        )}
      </Stack>
    </Stack>
  );
};
