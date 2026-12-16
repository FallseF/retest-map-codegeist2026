import React, { useState } from 'react';
import {
  Box, Button, Heading, Inline, Label, SectionMessage, Select, Stack, Text, Textfield, xcss,
} from '@forge/react';
import { Panel, changeLabel } from './shared';

const counterStyle = (borderLeftColor) =>
  xcss({
    borderLeftColor,
    borderLeftStyle: 'solid',
    borderLeftWidth: '4px',
    paddingInlineStart: 'space.150',
    paddingBlock: 'space.050',
    width: '25%',
  });

const COUNTERS = [
  { field: 'total', label: 'Total tests', style: counterStyle('color.border.bold') },
  { field: 'rerun', label: 'Rerun required', style: counterStyle('color.border.danger') },
  { field: 'reusable', label: 'Reusable', style: counterStyle('color.border.success') },
  { field: 'unknown', label: 'Unknown', style: counterStyle('color.border.warning') },
];

export const SummaryStrip = ({ evaluation }) => {
  const { change, counts, coveredBefore, invalidatedTestIds, notes } = evaluation;
  const appearance = counts.rerun > 0 || counts.unknown > 0 ? 'warning' : change.isBaseline ? 'information' : 'success';
  const title = change.isBaseline
    ? `${change.componentName} stays at ${change.toRevision}`
    : `${change.componentName}: ${changeLabel(change)} — ${invalidatedTestIds.length} of ${coveredBefore} passing tests invalidated`;
  const body = change.isBaseline
    ? `${counts.reusable} of ${counts.total} tests have a Pass that matches the current revisions. Pick a target revision to see what a change would cost.`
    : counts.rerun > 0
      ? `Rerun ${counts.rerun}. The other ${counts.reusable} reusable results still match every revision they rely on.`
      : counts.unknown > 0
        ? 'No rerun is required by this change, but some tests cannot be decided yet.'
        : 'Every test has a Pass under the target revision.';
  return (
    <Stack space="space.150">
      <Inline space="space.200" grow="fill">
        {COUNTERS.map(({ field, label, style }) => (
          <Box key={field} xcss={style}>
            <Heading as="h3" size="large">{String(counts[field])}</Heading>
            <Text color="color.text.subtle">{label}</Text>
          </Box>
        ))}
      </Inline>
      <SectionMessage appearance={appearance} title={title}>
        <Text>{body}</Text>
        {notes.map((note) => <Text key={note}>{note}</Text>)}
      </SectionMessage>
    </Stack>
  );
};

export const ChangeControls = ({ record, change, onChange }) => {
  const [custom, setCustom] = useState('');
  const component = record.components.find((candidate) => candidate.id === change.componentId);
  const toOption = ({ id, name, currentRevision }) => ({ value: id, label: `${name} (${currentRevision})` });
  const registered = [component.currentRevision, ...component.candidateRevisions];
  const revisions = registered.includes(change.targetRevision) ? registered : [...registered, change.targetRevision];
  const applyCustom = () => {
    if (custom.trim()) onChange({ componentId: component.id, targetRevision: custom.trim() });
  };
  return (
    <Panel>
      <Inline space="space.300" alignBlock="end" shouldWrap>
        <Box xcss={xcss({ width: '260px' })}>
          <Label labelFor="change-component">What changes?</Label>
          <Select
            inputId="change-component"
            options={record.components.map(toOption)}
            value={toOption(component)}
            onChange={(option) => {
              const next = record.components.find((candidate) => candidate.id === option.value);
              setCustom('');
              onChange({ componentId: next.id, targetRevision: next.currentRevision });
            }}
          />
        </Box>
        <Stack space="space.050">
          <Text weight="medium" size="small">To which revision?</Text>
          <Inline space="space.100" shouldWrap>
            {revisions.map((revision) => (
              <Button
                key={revision}
                isSelected={revision === change.targetRevision}
                onClick={() => onChange({ componentId: component.id, targetRevision: revision })}
              >
                {revision === component.currentRevision ? `${revision} (current)` : `${component.currentRevision} -> ${revision}`}
              </Button>
            ))}
          </Inline>
        </Stack>
        <Inline space="space.100" alignBlock="end">
          <Box xcss={xcss({ width: '150px' })}>
            <Label labelFor="custom-revision">Other revision</Label>
            <Textfield
              key={component.id}
              id="custom-revision"
              placeholder="e.g. F3"
              maxLength={40}
              onChange={(event) => setCustom(event.target.value)}
            />
          </Box>
          <Button onClick={applyCustom} isDisabled={!custom.trim()}>Try</Button>
        </Inline>
      </Inline>
    </Panel>
  );
};
