import React, { useState } from 'react';
import { Button, CodeBlock, Heading, Inline, Stack, Text } from '@forge/react';
import { rovoPrompt, SELECT_REVISION } from './shared';

export const RovoPanel = ({ record, evaluation, jira, busy, rovoEnabled, onAskRovo, ask }) => {
  const [output, setOutput] = useState(null);
  const { change } = evaluation;
  const input = { caseId: record.id, componentId: change.componentId, targetRevision: change.toRevision };
  // The output is only valid for the case version, the change and the Jira check it was made with.
  const signature = JSON.stringify([input, record.version, jira?.status, evaluation.tests]);
  const runTool = async () => {
    const result = await ask('previewTool', input);
    if (result) setOutput({ signature, text: JSON.stringify(result, null, 2) });
  };
  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading as="h3" size="small">Ask in Rovo Chat</Heading>
        <Text color="color.text.subtle">The Retest Reviewer agent calls the same rules as this page. It can read your cases but not change them.</Text>
        {change.isBaseline
          ? <Text>{`${SELECT_REVISION} to ask Rovo about a change.`}</Text>
          : <CodeBlock language="text" text={rovoPrompt(record.id, change)} shouldWrapLongLines />}
        {rovoEnabled
          ? (
            <Stack space="space.050">
              <Inline><Button isDisabled={change.isBaseline} onClick={onAskRovo}>Ask Rovo</Button></Inline>
              <Text size="small" color="color.text.subtle">
                {'If Rovo Chat does not open from this page, click Open Rovo Chat in the top bar -> Menu -> View all agents -> All agents -> Retest Reviewer.'}
              </Text>
            </Stack>
          )
          : <Text size="small">Rovo is not available on this site. Everything on this page works without it.</Text>}
      </Stack>
      <Stack space="space.100">
        <Heading as="h3" size="small">Check the tool output</Heading>
        <Text color="color.text.subtle">
          Runs the preview-retest action, which the agent, the skill and the MCP server share, with the change selected above.
        </Text>
        <Inline><Button isDisabled={busy} onClick={runTool}>Run preview-retest</Button></Inline>
        {output?.signature === signature && <CodeBlock language="json" text={output.text} />}
        {output && output.signature !== signature && (
          <Text color="color.text.subtle">The case or the change is different now, so the earlier output was removed. Run it again.</Text>
        )}
      </Stack>
    </Stack>
  );
};
