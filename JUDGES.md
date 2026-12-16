# Testing Retest Map

**Install link:** _added immediately after enabling Forge Sharing_

You need a Jira Cloud site, and you must be a site admin to install the app. Allow up to two minutes. If Jira reports a failed installation, check **Apps** first, because the app may be there already. The first page load can take a few seconds.

The steps are in three parts. Part 1 needs no project, API key or chat setup. Part 2 needs Rovo. Part 3 creates work items in a Jira project and removes them again. Each part starts with **Reset Demo**, so you can do them in any order or repeat them. Finish the cleanup in part 3 before you repeat that part.

## Part 1: the 30-second test

1. Open **Apps > Retest Map** and choose **Load Realistic Demo Scenario**. If the demo is already open, choose **Reset Demo**. Four tests pass. All four are **REUSABLE**.
2. Choose **F1 -> F2**. The bend and fatigue tests turn to **RERUN**. The electrical and visual tests stay **REUSABLE**.
3. Read the dependency path in the details: `Fixture (F1 -> F2)`, `Bend Measurement Rig (R1)`, `Bend Displacement Test`. The bend test never mentions the fixture. It is affected through the rig.
4. Choose **Record Pass under F2** on the bend test. One rerun is left.
5. Under **What changes?**, choose **Camera**, then **C1 -> C2**. Only Visual Inspection needs a rerun, and the details move to it.

**Reset Demo** restores the start at any time: four results, today's revisions, no linked work items. It affects only your own copy.

### Check that the answer is computed

Choose **Reset Demo** before each row.

| Try this | Expected result |
|---|---|
| Change **Bend Measurement Rig** to R2 | Bend and fatigue need a rerun |
| Change **Fixture** to F2. On the bend test, choose **Record New Pass**, then **Record New Fail** | `LATEST_FAILED`. The older Pass does not outrank it. |
| Type `f1` under **Other revision** and choose **Try** | It is read as F1. All four stay reusable. |
| **Components and tests**: edit Electrical Continuity Test, set the procedure to `v2` | `PROCEDURE_DRIFT`, Unknown, until you accept the v1 results |
| **Components and tests**: edit Fixture and set **Built on** to Bend Measurement Rig | `CYCLE_DETECTED`, two tests Unknown |
| **Components and tests**: delete Camera, then add a new component named Camera at C1 | `MISSING_DEPENDENCY`, Visual Inspection stays Unknown. The new camera does not inherit the old Pass. |

## Part 2: Rovo and MCP

### Rovo agent

1. Choose **Reset Demo**.
2. Under **What changes?**, choose **Fixture**, then **F1 -> F2**. The reset has set it back to F1, and **Ask Rovo** works only while a change is selected.
3. Open the **Rovo and MCP** tab below the table and choose **Ask Rovo**. The agent explains the same two reruns as the page.

   If Rovo Chat does not open from this page, click **Open Rovo Chat** in the top bar -> **Menu** -> **View all agents** -> **All agents** -> **Retest Reviewer**.

If you opened the agent from the top bar, paste this. It does not depend on the selection on the page:

```text
Can I reuse the bend test after the fixture changes to F2? Use case ECO-104 and show the dependency path.
```

Expected after **Reset Demo**: Rerun, `DEPENDENCY_CHANGED`, with the same path as on the page. If you recorded a Pass under F2 before asking, the answer is Reusable.

Open the chat from Jira. From Atlassian Home the agent may not see cases stored on the Jira site. It then asks you to open the app and never reports a pass.

The **Rovo and MCP** tab on the page runs the same action and shows its raw output, also on sites without Rovo. The output disappears when the case or the change is different from the one it was made for.

### MCP tool in Rovo Studio

1. Open Rovo Chat, choose **Create agent** and set it up manually.
2. Under **Tools**, choose **Add tools > Connected apps > Retest Map** and add **Preview retest impact**.
3. Publish the agent and ask: `What has to be retested in case ECO-104 if the camera changes to C2?`

Expected: only Visual Inspection.

### MCP tool in an external client

External access is off by default.

1. In `admin.atlassian.com`, open **Apps > Sites > your site > Connected apps > Retest Map > Details**. Scroll to **Tools** and choose **Enable tools**.
2. Add the server to your client. This is the command for Claude Code:

   ```bash
   claude mcp add --transport http retest-map https://mcp.atlassian.com/forge/3b1266bb-85f9-406b-b7a8-ab09ce96774b
   ```

3. Sign in from the client and select your site. If the site list is empty, step 1 has not been done for that site.
4. Load the demo in Jira, then ask: `Which tests must I rerun in case ECO-104 if the fixture changes to F2?` After **Reset Demo**, expect the bend and fatigue tests.

If the client repeats `User consent required`, ask the Retest Reviewer agent one question in Rovo Chat, then try again.

### The skill in an external agent

[`skills/retest-review/SKILL.md`](skills/retest-review/SKILL.md) tells an agent how to call the tool and how to read each reason code. It is the same file the Rovo agent uses, under the MIT license. The MCP server above works without it.

For Claude Code, run this in a copy of this repository, then start a new session:

```bash
mkdir -p ~/.claude/skills/retest-review
cp skills/retest-review/SKILL.md ~/.claude/skills/retest-review/SKILL.md
```

Then ask with `/retest-review Which tests must I rerun in case ECO-104 if the fixture changes to F2?` For another agent that reads `SKILL.md` files, copy the `retest-review` folder to the place where that agent looks for skills.

## Part 3: Jira work items, and how to remove them

1. Choose **Reset Demo**, then **Fixture** and **F1 -> F2**.
2. Open the **Jira work items** tab. It lists the five work items it would create. Choose **Create sample Jira work items...**, pick a project, and choose **Create**. The app uses a work type that the project allows.
3. Go to **Post retest summary to change work item** and read the preview. It is the full comment: two reruns, two reusable tests, and a line that says the data is synthetic. Choose **Post comment to** with the key of the change. The page confirms with the comment ID and a link. Nothing is posted before you choose the button.
4. The impact table now shows each key with its live status. Move one to Done in Jira and reload the page. The status changes and the verdict does not, because a Done status is not a test result.
5. Choose **Find related work items**. It lists the four test work items, which block the change in Jira, each marked **Registered**. The list disappears when the case changes, for example after the cleanup below.
6. Delete the work item of the bend test in Jira and reload. The test turns Unknown with `SOURCE_UNREADABLE`, and a warning appears above the table.

Clean up:

7. Choose **Delete sample Jira work items**. Expected: `Deleted 4. Unverified (404 or not visible) 1`. Jira gives the same answer for a deleted work item and a hidden one, so the app does not claim that it deleted the fifth.
8. You deleted that one yourself, so choose **Dismiss 1 unverified**. The cleanup list is empty. The comment is gone too, because it was on a work item that step 7 deleted.

**Reset Demo** removes the links from the demo at any point, but keeps the cleanup list. If you reset before step 7, you can still delete the work items here. Only work items the app created are ever deleted.

## Your own data

Choose **New Live Case**, add components and tests, and link existing work items by key. The app changes a linked work item in one case only: when you post the retest summary, it adds that comment to the work item of the change.
