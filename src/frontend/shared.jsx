import React from 'react';
import { Box, Icon, Inline, Link, Lozenge, SectionMessage, Stack, Text, xcss } from '@forge/react';

const VERDICTS = {
  Rerun: { label: 'RERUN', appearance: 'removed', glyph: 'retry', color: 'color.icon.danger' },
  Reusable: { label: 'REUSABLE', appearance: 'success', glyph: 'check-circle', color: 'color.icon.success' },
  Unknown: { label: 'UNKNOWN', appearance: 'default', glyph: 'question-circle', color: 'color.icon.subtle' },
};

/** Word, symbol and colour together, so the verdict never depends on colour alone. */
export const Verdict = ({ verdict }) => {
  const { label, appearance, glyph, color } = VERDICTS[verdict];
  return (
    <Inline space="space.050" alignBlock="center">
      <Icon glyph={glyph} label="" color={color} size="small" />
      <Lozenge appearance={appearance} isBold={verdict === 'Rerun'}>{label}</Lozenge>
    </Inline>
  );
};

const STATUS_APPEARANCE = { done: 'success', indeterminate: 'inprogress' };

/** Key and live status of a linked work item. The path is relative, so it works on any site. */
export const WorkItem = ({ issue, jira }) => {
  if (!issue) return <Text size="small" color="color.text.subtlest">No work item linked</Text>;
  const details = jira?.issues.find((candidate) => candidate.id === issue.id);
  const hidden = jira?.unreadableIssueIds.includes(issue.id);
  return (
    <Inline space="space.100" alignBlock="center" shouldWrap>
      <Link href={`/browse/${details?.key ?? issue.key}`} openNewTab>{details?.key ?? issue.key}</Link>
      {details && <Lozenge appearance={STATUS_APPEARANCE[details.statusCategory] ?? 'default'}>{details.status}</Lozenge>}
      {hidden && <Lozenge appearance="moved">Not readable</Lozenge>}
      {jira?.uncheckedIssueIds.includes(issue.id) && <Lozenge appearance="moved">Not checked</Lozenge>}
    </Inline>
  );
};

const CHECK_TITLES = {
  unreadable: 'Some linked work items cannot be read',
  notAuthorized: 'Jira did not accept your authorization',
  unavailable: 'Jira could not be reached',
};

/** Shown wherever a verdict depends on it, so that a failed Jira check is never overlooked. */
export const JiraCheckNotice = ({ jira }) =>
  jira?.warning ? (
    <SectionMessage appearance="warning" title={CHECK_TITLES[jira.status]}><Text>{jira.warning}</Text></SectionMessage>
  ) : null;

const panelStyle = xcss({
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'radius.large',
  padding: 'space.200',
});

export const Panel = ({ children }) => (
  <Box xcss={panelStyle}>
    <Stack space="space.200">{children}</Stack>
  </Box>
);

export const changeLabel = (change) =>
  change.isBaseline ? change.toRevision : `${change.fromRevision} -> ${change.toRevision}`;

/** Start of a hint for steps that make no sense while the component stays at its current revision. */
export const SELECT_REVISION = 'Select a target revision (for example, F1 -> F2)';

export const rovoPrompt = (caseId, change) =>
  `In Retest Map case ${caseId}, which tests must I rerun if ${change.componentName} changes to ${change.toRevision}? Explain the dependency path for each one.`;
