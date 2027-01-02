# wh-dev-tools: agent guidance

This repository holds the agent rules that every OrdinalFrontier repository uses.
[`README.md`](README.md) explains how the others get them.

- `main` is the integration branch. Create every work branch from a freshly fetched
  `origin/main` and open its pull request with `--base main`.
- [`shared-files.txt`](shared-files.txt) lists what the other repositories copy. A shared
  file must fit all of them: leave the paths, checks and runbooks of one repository to its
  own `AGENTS.md`.
- This repository is public. Keep credentials, private addresses and personal data out.
- Before opening a pull request, [run the tests](README.md#running-the-tests).

`README.md` owns what is shared and how to copy it, `docs/developer/app.md` the app and its
sessions, `docs/developer/assistant.md` the VS Code extension and its assistant,
`docs/developer/task-runner.md` how one task is split between agents,
`docs/developer/task-records.md` what is recorded of the agents' work,
`docs/developer/find-problems.md` how problems in it become proposals, and
`docs/developer/ai-development-policy.md` the rules for AI assistance.

<!-- shared-rules:begin -->
## Rules for every OrdinalFrontier repository

This section is the same in every repository. Change it in
[wh-dev-tools](https://github.com/twhAuto/wh-dev-tools).

### Tickets

Notion is the source of truth for task status. A ticket lives in the backlog of the
repository that its pull request changes:

| Repository | Project page | Backlog database | Ticket ID |
| --- | --- | --- | --- |
| `autonomous_battlefield`, `ordinalfrontier-infra` | **Autonomous Battlefield** | **Autonomous Battlefield Backlog** | `AB-NN` |
| `wh-dev-tools`, `wh-agent-skills` | **Agent Hub** | **Agent Hub Backlog** | `AH-NN` |

The workspace is private: find the page and database by those exact titles with Notion
search. Work that spans both backlogs has a ticket in each, and each links the other under
References; Depends On is only for a ticket that must finish first. Do not copy a backlog
into `README.md`. If Notion MCP is unavailable, continue safe repository work and report
that statuses could not be synchronized.

Every repository change by any agent (Claude, Codex, or another) must be linked to
a Notion ticket. Before the first edit, follow the
[link-ticket skill](https://github.com/twhAuto/wh-agent-skills/blob/main/link-ticket/SKILL.md):
find the matching ticket or create one, and carry its ID in the branch name, every commit
subject, the PR title and the PR Motivation. Never invent an ID; only the user can waive
the requirement for a specific change.

Workflow skills live in `.agents/skills/` (linked from `.claude/skills/`). Use the
matching skill for each task. The shared ones come from
[wh-agent-skills](https://github.com/twhAuto/wh-agent-skills), a submodule in
`.agents/shared-skills`: change them there. Follow the version in `.agents/skills/`; the links
in this file open the newest one. If the skills are missing, run
`git submodule update --init .agents/shared-skills`.

### Branches and pull requests

- Inspect the working tree first and preserve existing work; use an isolated
  worktree when needed. If fetching fails, say so rather than using a stale branch.
- Never base new work on another work branch by default.
- Run the applicable checks before opening a PR. Skipped or queued stages are not
  verification.
- Fix lint findings in the code. Do not suppress a rule or raise a limit without
  explicit user approval.
- At completed task boundaries, report branch/PR/head, goal, checks, unresolved
  findings and next step.

### Documentation

Docs describe the system as it is now, for someone new to the project. They are
not a change log: commits, PR descriptions and Notion tickets record what changed
and why. Follow the
[write-project-docs skill](https://github.com/twhAuto/wh-agent-skills/blob/main/write-project-docs/SKILL.md)
for every doc edit.

- **Current state only.** No ticket IDs, PR numbers, before/after measurements, or
  change words such as "adds", "now", "no longer", "existing" or "former". State
  compatibility with older data or clients as part of today's contract (for
  example, "results without per-type figures omit these lists"), once, in the
  owning doc. Rollout steps for one change belong in its PR and ticket; operations
  guides keep only standing procedures.
- **One owner per fact.** State each fact in its owning doc and link to it from
  elsewhere instead of restating it. The rest of this file names the owning docs.
- **Name the setting, not its result.** A figure worked out from a setting or
  default goes stale when the setting changes. Write "one checkpoint per decision
  interval", not the multiple that follows from the interval, and state a default
  only in its owning doc.
- **Merge, don't append.** Put new behavior into the section that already covers
  its topic and rewrite that section so it still reads as one description. Do not
  add a section per feature, ticket or migration. Delete text the change made stale
  or redundant.
- **Keep each doc at its level.** Architecture docs cover boundaries, data flows,
  invariants and trade-offs. Developer guides say where code lives and how to
  change it, not what each function or test does. Leave UI timings, cache sizes,
  keyboard handling and test inventories to the code unless a reader needs them to
  act.
- **No doc change is a valid outcome.** Internal changes that alter no documented
  behavior need no doc edit; say so in the PR, after checking that the docs remain
  accurate.

Check links, diagrams, examples, paths and commands in every touched doc against
the working tree.

### Cross-review between Codex and Claude

Meaningful agent-authored PRs get one full review from the other agent through the
raise-pr and cross-review skills, then focused follow-ups for as long as another round is
worth it. Agents may post advisory review and author-response comments on PRs; the
[cross-review guide](https://github.com/twhAuto/wh-agent-skills/blob/main/cross-review/guide.md)
defines the procedure, comment format and limits.

- Batch changes before review. After each round, decide whether another one is worth it
  and say why in the author response; the guide says when to go on, stop or ask the user.
  Set `--allow-extra-round` only for a round that you decided on this way. Never omit
  `--pr`, delete comments, or retry failed model calls to get around the limit.
- Trivial wording, formatting and low-risk preference edits may skip review; record
  the reason. Authentication, permissions, deployment behavior and substantive logic
  always need review, whatever the diff size. If the user asks to skip review for a
  PR, skip it and say so.
- Verify findings before fixing them. Fix or dispute blocking findings; decline a
  non-blocking one in a line when its fix is not worth the added complexity. Test
  the fixes and leave unresolved findings visible. Review is advisory: it does not
  replace CI or authorize merging or deployment. Reviewers must not edit the change or
  invoke another reviewer.
<!-- shared-rules:end -->
