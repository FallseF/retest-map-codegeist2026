import React, { useState } from 'react';
import {
  Box, Button, ButtonGroup, Code, Heading, Icon, Inline, Label, Lozenge, SectionMessage, Stack, Text, Textfield, xcss,
} from '@forge/react';
import { Panel, Verdict } from './shared';

const stepStyle = (isCause) =>
  xcss({
    backgroundColor: isCause ? 'color.background.warning' : 'color.background.neutral',
    borderColor: isCause ? 'color.border.warning' : 'color.border',
    borderWidth: isCause ? 'border.width.selected' : 'border.width',
    borderStyle: 'solid',
    borderRadius: 'radius.small',
    paddingBlock: 'space.075',
    paddingInline: 'space.150',
  });

const CausalPath = ({ steps, highlightCause }) => (
  <Stack space="space.050">
    {steps.map((step, position) => (
      <Stack key={`${position}-${step}`} space="space.050">
        {position > 0 && <Icon glyph="arrow-down" label="is used by" size="small" />}
        <Box xcss={stepStyle(highlightCause && position === 0)}>
          <Text weight={position === 0 || position === steps.length - 1 ? 'semibold' : 'regular'}>{step}</Text>
        </Box>
      </Stack>
    ))}
  </Stack>
);

const HISTORY_LIMIT = 6;

const History = ({ records, nameOf, usedId }) => {
  if (records.length === 0) return <Text color="color.text.subtle">No result recorded yet.</Text>;
  return (
    <Stack space="space.150">
      {records.slice(0, HISTORY_LIMIT).map((item) => (
        <Stack key={item.id} space="space.025">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Lozenge appearance={item.result === 'Pass' ? 'success' : 'removed'}>{item.result.toUpperCase()}</Lozenge>
            <Text weight="medium">{item.id}</Text>
            <Text size="small" color="color.text.subtle">{item.recordedAt.slice(0, 10)}</Text>
            {item.id === usedId && <Text size="small" color="color.text.subtle">decides the verdict</Text>}
          </Inline>
          <Text size="small" color="color.text.subtle">
            {item.snapshot.map((pair) => `${nameOf(pair.componentId)} ${pair.revision}`).join(', ')}, procedure {item.procedureRevision}
          </Text>
          {item.note && <Text size="small">{item.note}</Text>}
        </Stack>
      ))}
      {records.length > HISTORY_LIMIT && (
        <Text size="small" color="color.text.subtle">{records.length - HISTORY_LIMIT} older results not shown.</Text>
      )}
    </Stack>
  );
};

export const DetailPanel = ({ record, evaluation, test, busy, onRecord, onAcceptProcedure }) => {
  const [note, setNote] = useState('');
  const nameOf = (id) => record.components.find((component) => component.id === id)?.name ?? id;
  const history = record.evidence
    .filter((item) => item.testId === test.testId)
    .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt) || b.sequence - a.sequence);
  const deciding = history.find((item) => item.id === test.evidenceId);
  const canRecord = test.requiredRevisions.length > 0;
  const submit = (result) => {
    onRecord(test.testId, result, note.trim() || undefined);
    setNote('');
  };
  return (
    <Panel>
      <Stack space="space.100">
        <Heading as="h3" size="small">{test.testName}</Heading>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Verdict verdict={test.verdict} />
          <Code>{test.reasonCode}</Code>
        </Inline>
        <Text>{test.explanation}</Text>
        {test.notes.map((line) => <Text key={line}>{line}</Text>)}
      </Stack>

      <Stack space="space.100">
        <Heading as="h4" size="xxsmall">Dependency path</Heading>
        <CausalPath steps={test.causalPath} highlightCause={test.verdict !== 'Reusable'} />
      </Stack>

      <Stack space="space.100">
        <Heading as="h4" size="xxsmall">Recorded results</Heading>
        <History records={history} nameOf={nameOf} usedId={test.evidenceId} />
      </Stack>

      {test.reasonCode === 'PROCEDURE_DRIFT' && deciding && (
        <SectionMessage appearance="warning" title="The test procedure changed after this Pass">
          <Text>If you have checked the change and older results still apply, confirm it here.</Text>
          <Button isDisabled={busy} onClick={() => onAcceptProcedure(test.testId, deciding.procedureRevision)}>
            {`Accept ${deciding.procedureRevision} results`}
          </Button>
        </SectionMessage>
      )}

      {canRecord ? (
        <Stack space="space.100">
          <Heading as="h4" size="xxsmall">Record a new result</Heading>
          <Text size="small" color="color.text.subtle">
            Stored against {test.requiredRevisions.map((pair) => `${nameOf(pair.componentId)} ${pair.revision}`).join(', ')}.
          </Text>
          <Box>
            <Label labelFor="evidence-note">Measured value or note (optional)</Label>
            <Textfield
              key={`${test.testId}-${history.length}`}
              id="evidence-note"
              maxLength={300}
              onChange={(event) => setNote(event.target.value)}
            />
          </Box>
          <ButtonGroup label="Record a result">
            <Button appearance="primary" isDisabled={busy} onClick={() => submit('Pass')}>Record New Pass</Button>
            <Button isDisabled={busy} onClick={() => submit('Fail')}>Record New Fail</Button>
          </ButtonGroup>
        </Stack>
      ) : (
        <Text color="color.text.subtle">
          Results can be recorded for {evaluation.change.componentName} once the dependencies of this test are complete.
        </Text>
      )}
    </Panel>
  );
};
