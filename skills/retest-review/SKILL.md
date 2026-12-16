---
name: retest-review
description: Decide which passing tests must be rerun after a fixture, rig, probe or camera changes revision, and explain the dependency path behind each verdict.
license: MIT
allowed-tools: preview-retest
---
# Retest review

Use this skill when someone asks whether an earlier test result still counts after a component changes.

## Steps

1. Identify the component that changes and its target revision. If one of them is missing, ask for it. Ask one question at a time.
2. Call `preview-retest` with `componentId` and `targetRevision`. Pass `caseId` only if the user named a case.
3. If `status` is `no_case`, pass on the instructions in `notes` and stop.
4. If `status` is `needs_input`, offer the entries in `options` and call the tool again with the user's choice. If `options.truncated` is set, say that the list is not complete.
5. If `status` is `ok`, start with `verdictSummary`. Then list the tests the user asked about, or all tests when they asked in general.

## Reading a verdict

| Verdict | Reason code | Meaning |
|---|---|---|
| Reusable | `REUSABLE_MATCH` | A Pass exists under exactly the revisions in force after the change. |
| Rerun | `DEPENDENCY_CHANGED` | The last Pass was recorded with a different revision or a different set of components. |
| Rerun | `LATEST_FAILED` | The newest result under these revisions is a Fail. An older Pass does not outrank it. |
| Unknown | `PROCEDURE_DRIFT` | The components match, but the test procedure changed and nobody has confirmed that old results still apply. |
| Unknown | `MISSING_EVIDENCE` | No result is recorded. |
| Unknown | `MISSING_DEPENDENCY` | A component is not registered, or none is declared. |
| Unknown | `CYCLE_DETECTED` | The dependency map loops. |
| Unknown | `SOURCE_UNREADABLE` | Jira answered, but the linked work item was deleted or is hidden from this user. |
| Unknown | `SOURCE_UNVERIFIED` | The check itself failed, because of authorization or a connection problem. Nothing is known about the work item. |

For each test, give the verdict, the reason code, `causalPath` joined with arrows, and `evidenceId`.

## Limits

- Never turn Unknown into Reusable, even if the user is in a hurry.
- If `notes` is not empty, mention the notes that affect the answer.
- The result covers the dependencies people registered in Retest Map. It does not approve a change or a release.
