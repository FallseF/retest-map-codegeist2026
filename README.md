# Retest Map

A Jira app for test and manufacturing engineers. Change one fixture and see which passing tests still count, and why.

A test result is only evidence for the setup it was measured with. When a fixture moves from F1 to F2, the product is the same and the Jira work items still say Done, but some of those results were measured on a setup that no longer exists. Retest Map records the revisions behind every result, follows the dependencies, and sorts each test into **Rerun**, **Reusable** or **Unknown**.

Judges: start with [JUDGES.md](JUDGES.md).

## How it works

```mermaid
flowchart LR
  subgraph Jira
    Page["Retest Map page<br/>UI Kit, jira:globalPage"]
    Issues[("Work items")]
    TWG[("Teamwork Graph")]
  end
  subgraph Rovo
    Agent["rovo:agent<br/>Retest Reviewer"]
    Skill["rovo:skill<br/>retest-review"]
    MCP["rovo:mcp<br/>Studio and external clients"]
  end
  Page -->|invoke| Resolver["resolver.ts"]
  Agent --> Action["action preview-retest<br/>read-only"]
  Skill --> Action
  MCP --> Action
  Resolver --> Store[("Forge KVS<br/>keys per account")]
  Action --> Store
  Resolver -->|as the user| Issues
  Action -->|as the user| Issues
  Resolver -.->|suggestions only| TWG
  Page --> Engine
  Action --> Engine["src/engine<br/>pure functions"]
```

The page, the agent, the skill and the MCP server use one evaluation function, `evaluateRetest`. The page runs it in the browser, so a what-if answers without a server call. The action runs it on Forge. `tests/actions.test.ts` compares both, field by field, for every component and revision in the demo. No language model takes part in a verdict.

## Rules

For each test, the engine collects every component the test relies on, directly or through another component, with the revision in force after the change. It compares that set with the set stored in each result. The first matching row decides.

| Condition | Verdict | Reason code |
|---|---|---|
| The dependency map loops | Unknown | `CYCLE_DETECTED` |
| A component is not registered, or none is declared | Unknown | `MISSING_DEPENDENCY` |
| The linked work item cannot be read by this user | Unknown | `SOURCE_UNREADABLE` |
| No result is recorded | Unknown | `MISSING_EVIDENCE` |
| Newest result under exactly these revisions is a Fail | Rerun | `LATEST_FAILED` |
| It is a Pass, but the procedure changed and nobody confirmed it | Unknown | `PROCEDURE_DRIFT` |
| It is a Pass under the current or a confirmed procedure | Reusable | `REUSABLE_MATCH` |
| Results exist only for other revisions | Rerun | `DEPENDENCY_CHANGED` |

A Done status in Jira is never read as a Pass.

## Data and permissions

| Scope | Used for |
|---|---|
| `storage:app` | Cases, in Forge KVS |
| `read:jira-work` | Live key and status of linked work items, always as the current user |
| `write:jira-work` | "Create sample Jira work items" and deleting those same items. Nothing else writes to Jira. |
| `read:graph:issue:jira` | Suggestions for tests that may be missing. Falls back to Jira issue links and shows which source answered. |

- The app has no external egress, no remote backend and no LLM calls of its own.
- KVS keys contain the caller's account ID, which is taken from the Forge invocation context. Account IDs in tool input are ignored, and another person's case ID resolves to nothing.
- Titles and statuses of work items are read on demand and not stored.

## Limits

- A case belongs to one person. Sharing is not implemented.
- A case holds 40 components and 100 tests.
- The answer covers the dependencies people registered. It does not approve a change, a release or regulatory compliance.
- Saving checks a version number to catch edits from a second tab. Two saves in the same instant are not serialised, because Forge KVS has no compare-and-set.

## Layout

| Path | Content |
|---|---|
| `src/engine/` | Types, dependency resolution, verdict rules. No Forge imports. |
| `src/actions/previewRetest.ts` | The shared action |
| `src/resolver.ts`, `src/service/` | Page functions, validation, case edits |
| `src/storage/`, `src/jira/`, `src/demo/` | KVS access, Jira REST and Teamwork Graph, demo data |
| `src/frontend/` | UI Kit page |
| `skills/retest-review/` | Agent skill |

## Develop

Needs Node.js 22 or later.

```bash
npm ci
npm run verify   # types, manifest, tests, and a build with Forge's own bundler
```

First deployment, in your own terminal because the login is interactive:

```bash
npx forge login
npx forge site provision
npx forge register "Retest Map"
```

`forge register` replaces the placeholder `app.id` in `manifest.yml`. Then run `npx forge lint`, `npx forge deploy` and `npx forge install`.

### `app.rovo` and the published schema

Apps with `rovo:skill` or `rovo:mcp` need `app.rovo` for deployments from 2027-01-05 ([manifest reference](https://developer.atlassian.com/platform/forge/manifest-reference/)). The JSON schema in `@forge/manifest` 13.11.0 does not list that property and reports `app should NOT have additional property 'rovo'`. The Forge CLI 16.2.0 skips the JSON schema when it lints, so it is not affected. `npm run validate:manifest` therefore runs the CLI's validators on the full file, the JSON schema on the file without `app.rovo`, and checks `app.rovo` against its documented limits.
