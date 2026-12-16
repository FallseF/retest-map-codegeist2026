import React from 'react';
import { Button, Code, DynamicTable, Inline, Stack, Text } from '@forge/react';
import { Verdict, WorkItem } from './shared';

const HEAD = {
  cells: [
    { key: 'test', content: 'Test', width: 28 },
    { key: 'depends', content: 'Relies on', width: 22 },
    { key: 'verdict', content: 'Verdict', width: 15 },
    { key: 'reason', content: 'Reason code', width: 19 },
    { key: 'action', content: 'Action', width: 16 },
  ],
};

export const ImpactTable = ({ record, evaluation, jira, selectedId, busy, onSelect, onRecord }) => {
  const nameOf = (id) => record.components.find((component) => component.id === id)?.name ?? id;
  const target = evaluation.change.toRevision;
  const rows = evaluation.tests.map((test) => {
    const source = record.tests.find((candidate) => candidate.id === test.testId);
    const affected = test.requiredRevisions.some((pair) => pair.componentId === evaluation.change.componentId);
    const relies = test.requiredRevisions.map((pair) => `${nameOf(pair.componentId)} ${pair.revision}`);
    return {
      key: test.testId,
      cells: [
        {
          key: 'test',
          content: (
            <Stack space="space.050">
              <Text weight="semibold">{test.testName}</Text>
              <WorkItem issue={source.issue} jira={jira} />
            </Stack>
          ),
        },
        {
          key: 'depends',
          content: <Text>{(relies.length > 0 ? relies : source.dependsOn.map(nameOf)).join(', ') || 'Nothing declared'}</Text>,
        },
        { key: 'verdict', content: <Verdict verdict={test.verdict} /> },
        { key: 'reason', content: <Code>{test.reasonCode}</Code> },
        {
          key: 'action',
          content: (
            <Inline space="space.100" shouldWrap>
              <Button spacing="compact" isSelected={test.testId === selectedId} onClick={() => onSelect(test.testId)}>
                Inspect
              </Button>
              {test.verdict !== 'Reusable' && test.requiredRevisions.length > 0 && (
                <Button
                  spacing="compact"
                  appearance="primary"
                  isDisabled={busy}
                  onClick={() => onRecord(test.testId, 'Pass')}
                >
                  {affected ? `Record Pass under ${target}` : 'Record Pass'}
                </Button>
              )}
            </Inline>
          ),
        },
      ],
    };
  });
  if (rows.length === 0) return <Text color="color.text.subtle">No tests yet. Add one under Components and tests.</Text>;
  return (
    <DynamicTable
      label="Effect of the change on each test"
      head={HEAD}
      rows={rows}
      rowsPerPage={25}
      highlightedRowIndex={evaluation.tests.findIndex((test) => test.testId === selectedId)}
    />
  );
};
