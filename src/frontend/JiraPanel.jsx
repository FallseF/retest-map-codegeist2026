import React, { useState } from 'react';
import {
  Box, Button, Heading, Inline, Label, Link, Lozenge, SectionMessage, Select, Stack, Text, Textfield, xcss,
} from '@forge/react';
import { WorkItem } from './shared';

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

const SampleWorkItems = ({ record, busy, call, ask }) => {
  const [projects, setProjects] = useState(null);
  const [project, setProject] = useState(null);
  const loadProjects = async () => {
    const data = await ask('listProjects');
    if (data) setProjects(data.projects);
  };
  if (record.createdIssues.length > 0) {
    return (
      <Inline space="space.200" alignBlock="center" shouldWrap>
        <Text>{record.createdIssues.length} sample work items exist: {record.createdIssues.map((issue) => issue.key).join(', ')}.</Text>
        <Button appearance="danger" isDisabled={busy} onClick={() => call('deleteSampleIssues')}>Delete sample Jira work items</Button>
      </Inline>
    );
  }
  if (!projects) {
    return <Button isDisabled={busy} onClick={loadProjects}>Create sample Jira work items...</Button>;
  }
  if (projects.length === 0) {
    return <Text>You cannot create work items in any project on this site. The demo works without them.</Text>;
  }
  return (
    <Inline space="space.100" alignBlock="end" shouldWrap>
      <Box xcss={xcss({ width: '280px' })}>
        <Label labelFor="sample-project">Create 5 work items in</Label>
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
        onClick={() => call('createSampleIssues', { projectId: project.value })}
      >
        Create
      </Button>
    </Inline>
  );
};

export const JiraPanel = ({ record, jira, busy, call, ask }) => {
  const [related, setRelated] = useState(null);
  const registered = new Set([record.changeIssue, ...record.tests.map((test) => test.issue)].filter(Boolean).map((issue) => issue.id));
  const findRelated = async () => setRelated(await ask('findRelated', { caseId: record.id }));
  return (
    <Stack space="space.300">
      {jira?.warning && <SectionMessage appearance="warning"><Text>{jira.warning}</Text></SectionMessage>}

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
            Optional. Creates one work item for the change and one per test, in a project you choose. Only these can be deleted here.
          </Text>
          <SampleWorkItems record={record} busy={busy} call={call} ask={ask} />
        </Stack>
      )}

      <Stack space="space.100">
        <Heading as="h3" size="small">Tests you may have missed</Heading>
        <Text color="color.text.subtle">
          Looks up work items around the linked change. They affect no verdict until you register a test for them.
        </Text>
        <Inline><Button isDisabled={busy || !record.changeIssue} onClick={findRelated}>Find related work items</Button></Inline>
        {!record.changeIssue && <Text size="small">Link the change to a work item first.</Text>}
        {related && (
          <Stack space="space.100">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text>Source:</Text>
              <Lozenge appearance="inprogress">{related.source}</Lozenge>
              <Text size="small" color="color.text.subtle">{related.note}</Text>
            </Inline>
            {related.issues.length === 0 && <Text>No links found. This does not prove that no test is missing.</Text>}
            {related.issues.map((issue) => (
              <Inline key={issue.id} space="space.100" alignBlock="center" shouldWrap>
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
