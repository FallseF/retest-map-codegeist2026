import React, { useState } from 'react';
import {
  Box, Button, ButtonGroup, Heading, Inline, Label, SectionMessage, Select, Stack, Text, Textfield, xcss,
} from '@forge/react';
import { MAX_REVISION_LENGTH, resolveRevision } from '../engine';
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
        <Stack space="space.050">
          <Text>{body}</Text>
          {notes.map((note) => <Text key={note}>{note}</Text>)}
        </Stack>
      </SectionMessage>
    </Stack>
  );
};

export const ChangeControls = ({ record, change, onChange }) => {
  const [custom, setCustom] = useState('');
  const [ambiguous, setAmbiguous] = useState(null);
  const component = record.components.find((candidate) => candidate.id === change.componentId);
  const toOption = ({ id, name, currentRevision }) => ({ value: id, label: `${name} (${currentRevision})` });
  const registered = [component.currentRevision, ...component.candidateRevisions];
  const selected = resolveRevision(component, change.targetRevision);
  const revisions =
    selected.status !== 'ok' || registered.includes(selected.revision) ? registered : [...registered, selected.revision];
  // An edit can leave the selected revision ambiguous. Then the page shows this question instead of results.
  const question = ambiguous ?? (selected.status === 'ambiguous' ? { typed: change.targetRevision, candidates: selected.candidates } : null);
  const choose = (targetRevision) => {
    setAmbiguous(null);
    onChange({ componentId: component.id, targetRevision });
  };
  const applyCustom = () => {
    const match = resolveRevision(component, custom);
    if (match.status === 'ok') choose(match.revision);
    if (match.status === 'ambiguous') setAmbiguous({ typed: custom.trim(), candidates: match.candidates });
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
              setAmbiguous(null);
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
                onClick={() => choose(revision)}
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
              id="custom-revision"
              placeholder="e.g. F3"
              maxLength={MAX_REVISION_LENGTH}
              value={custom}
              onChange={(event) => {
                setCustom(event.target.value);
                setAmbiguous(null);
              }}
            />
          </Box>
          <Button onClick={applyCustom} isDisabled={!custom.trim()}>Try</Button>
        </Inline>
      </Inline>
      {question && (
        <SectionMessage appearance="warning" title={`"${question.typed}" matches several revisions`}>
          <Stack space="space.100">
            <Text>They differ only in upper and lower case. Choose the one you mean.</Text>
            <ButtonGroup label="Matching revisions">
              {question.candidates.map((revision) => (
                <Button key={revision} onClick={() => choose(revision)}>{`Use ${revision}`}</Button>
              ))}
            </ButtonGroup>
          </Stack>
        </SectionMessage>
      )}
    </Panel>
  );
};
