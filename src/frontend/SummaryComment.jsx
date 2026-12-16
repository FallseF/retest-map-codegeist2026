import React, { useState } from 'react';
import { Button, CodeBlock, Heading, Inline, Link, SectionMessage, Stack, Text } from '@forge/react';
import { buildSummaryComment } from '../engine';
import { SELECT_REVISION } from './shared';

/** Shows the whole comment first. It is posted only when the user chooses the button. */
export const SummaryComment = ({ record, evaluation, busy, askOnCase }) => {
  const [posted, setPosted] = useState(null);
  const issue = record.changeIssue;
  const change = evaluation?.change;
  const canPost = Boolean(issue && change && !change.isBaseline);
  const text = change && (issue || !change.isBaseline) ? buildSummaryComment(record, evaluation).text : null;
  // A confirmation belongs to the comment it was given for. It goes away for good once anything changes.
  const signature = JSON.stringify([record.version, issue?.key, change?.componentId, change?.toRevision, text]);
  if (posted && posted.signature !== signature) setPosted(null);

  const post = async () => {
    const result = await askOnCase('postSummaryComment', {
      changeIssueKey: issue.key,
      componentId: change.componentId,
      targetRevision: change.toRevision,
      text,
    });
    if (result) setPosted({ ...result, signature });
  };
  return (
    <Stack space="space.100">
      <Heading as="h3" size="small">Post retest summary to change work item</Heading>
      <Text color="color.text.subtle">
        Adds the result of the selected change as a comment, with your Jira permissions. Everyone who can see the work item can read it.
      </Text>
      {text && (
        <Stack space="space.050">
          <Text weight="medium">{canPost ? 'Full text of the comment:' : 'Preview:'}</Text>
          <CodeBlock language="text" text={text} shouldWrapLongLines />
        </Stack>
      )}
      {!issue && <Text size="small">Link the change to a work item first.</Text>}
      {(!change || change.isBaseline) && <Text size="small">{`${SELECT_REVISION} to post its summary.`}</Text>}
      <Inline>
        <Button isDisabled={busy || !canPost || Boolean(posted)} onClick={post}>
          {issue ? `Post comment to ${issue.key}` : 'Post comment'}
        </Button>
      </Inline>
      {posted?.signature === signature && (
        <SectionMessage appearance="success">
          <Text>
            {`Posted comment ${posted.commentId} to `}
            <Link href={`/browse/${posted.issueKey}?focusedCommentId=${posted.commentId}`} openNewTab>{posted.issueKey}</Link>.
          </Text>
        </SectionMessage>
      )}
    </Stack>
  );
};
