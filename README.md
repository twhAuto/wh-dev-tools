# wh-dev-tools

OrdinalFrontier is a deterministic strategy battle simulator whose factions can be played
by AI. [autonomous_battlefield](https://github.com/twhAuto/autonomous_battlefield) holds
the game. This repository holds the rules that the project's repositories share for working
with coding agents (Claude Code and Codex):

| Shared | Where |
| --- | --- |
| Rules that every agent follows | the marked section of [`AGENTS.md`](AGENTS.md) |
| What a pull request must say about AI assistance | [policy](docs/developer/ai-development-policy.md), [template](.github/pull_request_template.md) |

[`shared-files.txt`](shared-files.txt) is the full list. The shared skills, including the
review of one agent's change by the other, are in
[wh-agent-skills](https://github.com/twhAuto/wh-agent-skills).

It also holds the tools of Agent Hub:

- the [app](docs/developer/app.md) is a window of its own, in which you run any number of sessions
  in each project, and see what is open in it, which agents are installed and what is left of their
  limits
- the [assistant](docs/developer/assistant.md) is a smaller version of it inside VS Code
- the [task runner](docs/developer/task-runner.md) gives the parts of one task to different
  agents and joins what they hand back
- the [task records](docs/developer/task-records.md) show what each piece of work took
- the [problem finder](docs/developer/find-problems.md) looks in them for problems that keep
  coming back, and proposes a change to a rule or skill for each

## How a repository uses them

Each repository keeps its own copy of the files, from one fixed version, so it works
offline and a change here reaches it only through a pull request there. The version and a
checksum of each file are in its `.shared-files.json`.

```bash
python3 scripts/dev/shared-files.py check           # fails when a copy was edited
python3 scripts/dev/shared-files.py update          # copies the latest version
python3 scripts/dev/shared-files.py update <commit> # copies a chosen version
```

The repository's CI runs `check`. An update stops when a copy was edited there, so that
no work is lost.

To start using the files in a repository:

1. Here, add the repository and its backlog to the table under **Tickets** in
   [`AGENTS.md`](AGENTS.md), and merge that pull request: `update` copies from `main`.
2. Add these two lines to its `AGENTS.md`, where the shared rules should appear:

   ```markdown
   <!-- shared-rules:begin -->
   <!-- shared-rules:end -->
   ```

3. Copy [`shared-files.py`](scripts/dev/shared-files.py) to its `scripts/dev/` and run
   `update`.
4. In the rest of its `AGENTS.md`, name its integration branch, its checks and the doc
   that owns each topic. The skills refer to these.
5. Add the skills as a submodule, as
   [wh-agent-skills](https://github.com/twhAuto/wh-agent-skills#add-the-skills-to-a-project)
   describes.
6. Add `check` to its CI.

## Changing a shared file

Change it here in a pull request, then run `update` in each repository.

## Running the tests

The tools need Python 3.12 and Git, and the tests of the app and the extension Node.js 22.22.2, 24.15
or newer. The tests of the task runner and the problem finder also need the shared skills, which the
first command fetches, and the runner's need Pillow. The tests use stand-ins for the agents, VS Code
and the logs, so they cost nothing.

```bash
git submodule update --init .agents/shared-skills
python3 scripts/test/test-shared-files.py
python3 scripts/test/test-run-tasks.py
python3 scripts/test/test-task-records.py
python3 scripts/test/test-find-problems.py
python3 scripts/test/test-list-sessions.py
node --test extension/test/*.test.js
(cd app && npm ci --ignore-scripts && npm run lint && npm run build && npm test)
```

## Licence

See [LICENSE](LICENSE). The source is published for portfolio and learning purposes.
