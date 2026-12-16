# Privacy

Last updated: 2026-12-16

Retest Map is a Jira app that runs on Atlassian Forge. This page describes what the code in this repository does with data.

## Where data is stored

The app stores data only in Atlassian Forge KVS (scope `storage:app`), separately for each site it is installed on. It declares no external network access. It sends nothing to servers of the developer or of third parties, calls no language model itself, and contains no analytics or tracking.

## What is stored

- Cases: title, product or bench, components with their revisions and dependencies, tests with their procedure revisions, and times of creation and last change
- Test results: Pass or Fail, the time, the revisions in force, and the optional note you type
- Jira work items you link or let the app create: their ID and key only
- While sample work items are being created: the project ID, the start time and the planned names, so that an interrupted attempt can be cleaned up
- A list of your cases and which one you opened last

For simultaneous saves, the app normally keeps the content of the last ten versions of a case and of the list, the current one included.

Your Atlassian account ID is part of every storage key. This keeps each person's cases apart. The app does not show your cases to other users.

Summaries and statuses of Jira work items are not stored. The app reads them with your own Jira permissions each time it needs them. To find sample work items after an interrupted attempt, it also reads their labels, creator and creation time, and does not store those either.

Please do not type personal or confidential information into notes if your organization does not want it in Forge storage.

## What is written to Jira

The app writes to Jira only when you choose a button, and always with your own permissions:

- create sample work items, link them to each other, and delete them again
- post a retest summary as a comment on the work item of the change

The page shows the full text of the comment before you post it. The comment contains the case title and ID, the change, and for each test its name, verdict, reason code, dependency path and result ID. It does not contain your notes. Everyone who can see the work item can read the comment. Deleting a case in Retest Map does not delete a comment.

## Rovo and MCP

If you ask the Retest Reviewer agent, or connect a Rovo agent or an external MCP client, the `preview-retest` action returns data from your case: titles, components, revisions, test names, keys of linked work items, verdicts, and the result behind each verdict. Notes typed with a result are not included. Rovo, or the external client you connected, then processes that answer under its own terms. External access is off until an administrator enables it.

## Deleting data

- **Delete case** overwrites the content of a live case, including the earlier versions the app still keeps. Version markers stay in storage, and their keys contain your account ID and the case ID. They prevent a late save from bringing the case back. The app does not remove these keys.
- If Forge storage fails while earlier versions are being overwritten, the app does not repeat that step, and an earlier version can remain. The case can no longer be opened in the app.
- The demo case can be reset but not deleted on the page. **Reset Demo** restores the original results. Earlier versions stay in storage until ten newer saves have been made.

## Logs

If something fails, the app writes a technical error message to its Forge logs, which the developer can read. The app does not log cases, results or notes on purpose. An error message can contain a technical identifier.

## Questions

Open an issue in this repository. Do not include confidential data, because issues are public.
