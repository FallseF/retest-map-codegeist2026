# Testing Retest Map

**Install link:** _added after the production deployment_

You need a Jira Cloud site. The app asks for one Teamwork Graph permission, so an organization admin has to approve the installation. Allow up to two minutes. If Jira reports a failed installation, check **Apps** first, because the app may be there already. The first page load can take a few seconds.

No project, API key or chat setup is needed for the 30-second test.

## 30-second test

1. Open **Apps > Retest Map** and choose **Load Realistic Demo Scenario**. Four tests pass. All four are **REUSABLE**.
2. Choose **F1 -> F2**. The bend and fatigue tests turn to **RERUN**. The electrical and visual tests stay **REUSABLE**.
3. Read the dependency path on the right: `Fixture (F1 -> F2)`, `Bend Measurement Rig (R1)`, `Bend Displacement Test`. The bend test never mentions the fixture. It is affected through the rig.
4. Choose **Record Pass under F2** on the bend test. One rerun is left.

**Reset Demo** restores the start at any time. It affects only your own copy.

## Check that the answer is computed

| Try this | Expected result |
|---|---|
| Change **Camera** to C2 | Only Visual Inspection needs a rerun |
| Change **Bend Measurement Rig** to R2 | Bend and fatigue need a rerun |
| After step 4, choose **Record New Fail** on the bend test | `LATEST_FAILED`. The older Pass does not outrank it. |
| **Components and tests**: edit Electrical Continuity Test, set the procedure to `v2` | `PROCEDURE_DRIFT`, Unknown, until you accept the v1 results |
| **Components and tests**: edit Fixture and set **Built on** to Bend Measurement Rig | `CYCLE_DETECTED`, two tests Unknown |
| **Components and tests**: delete Camera | `MISSING_DEPENDENCY`, Visual Inspection Unknown |

## With Jira work items

1. Open the **Jira work items** tab and choose **Create sample Jira work items...**. Pick a project. The app creates five work items, using a work type that the project allows.
2. The impact table now shows each key with its live status. Move one to Done in Jira and reload the page. The status changes and the verdict does not, because a Done status is not a test result.
3. Delete one of the test work items in Jira and reload. Its test turns Unknown with `SOURCE_UNREADABLE`.
4. Choose **Find related work items**. The source is shown as Teamwork Graph or Jira REST fallback. New work items take several minutes to appear in Teamwork Graph, so expect the fallback at first.
5. Choose **Delete sample Jira work items**. Only work items created in step 1 are deleted.

To use your own data, choose **New Live Case**, add components and tests, and link existing work items by key.

## Rovo agent

Load the demo first. Choose **Ask Rovo** on the page, or open Rovo Chat in Jira, select **Retest Reviewer**, and paste:

```text
Can I reuse the bend test after the fixture changes to F2? Use case ECO-104 and show the dependency path.
```

Expected after **Reset Demo**: Rerun, `DEPENDENCY_CHANGED`, with the same path as on the page. If you recorded a Pass under F2 before asking, the answer is Reusable.

Open the chat from Jira. From Atlassian Home the agent may not see cases stored on the Jira site. It then asks you to open the app and never reports a pass.

The **Rovo and MCP** tab on the page runs the same action and shows its raw output, also on sites without Rovo.

## MCP tool in Rovo Studio

1. Open Rovo Chat, choose **Create agent** and set it up manually.
2. Under **Tools**, choose **Add tools > Connected apps > Retest Map** and add **Preview retest impact**.
3. Publish the agent and ask: `What has to be retested in case ECO-104 if the camera changes to C2?`

Expected: only Visual Inspection.

## MCP tool in an external client

External access is off by default.

1. In `admin.atlassian.com`, open **Apps > Sites > your site > Connected apps > Retest Map > Details**. Scroll to **Tools** and choose **Enable tools**.
2. Add the server to your client. `APP_ID` is the UUID at the end of `app.id` in `manifest.yml`.

   ```bash
   claude mcp add --transport http retest-map https://mcp.atlassian.com/forge/APP_ID
   ```

3. Sign in from the client and select your site. If the site list is empty, step 1 has not been done for that site.

If the client repeats `User consent required`, ask the Retest Reviewer agent one question in Rovo Chat, then try again.
