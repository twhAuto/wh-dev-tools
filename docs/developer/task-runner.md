# Task runner

The task runner splits one task between agents, so that each part goes to the agent that
suits it. For example, Codex draws a picture while Claude writes the page that shows it. The
runner starts the workers, decides whether each part passed, and joins the parts on one
branch. It never commits, pushes or merges.

## Steps

1. **The lead writes the plan.** The lead is the agent that the user works with. It finds the
   ticket, splits the task, and fixes every detail that the parts share, such as file names,
   sizes and folders.
2. **The runner does the parts.** At most two workers run at once. You can
   [watch them in VS Code](assistant.md#use-it) while they work.
3. **The runner joins them** in a worktree on the plan's branch, staged but not committed.
4. **The lead reads the whole change, then runs the check.** The check runs the joined code with
   the user's own access, unlike the workers, so nobody should run it unread. The lead also
   looks at the parts together, because no worker saw the other's, and repeats the check after
   any fix.
5. **The lead finishes.** It commits the change, opens one draft pull request and has it
   cross-reviewed by the agent that did not write the code. A person merges it.

```bash
python3 scripts/hub/run-tasks.py run plan.json --repo ../autonomous_battlefield
python3 scripts/hub/run-tasks.py check ~/agent-hub/runs/<run>
```

It needs Linux with systemd, `claude` and `codex` on the `PATH` and signed in, the
`.agents/shared-skills` submodule, and Pillow for pictures.

## The plan

```json
{
  "ticket": "AB-12",
  "branch": "feat/ab-12-sky",
  "base": "origin/dev",
  "shared": "The picture is web/sky.webp, 1600 x 900 pixels, dark enough for white text.",
  "check": "cd web && npm ci && npm test",
  "parts": [
    {
      "name": "picture",
      "agent": "codex",
      "goal": "Draw a night sky over hills, without text.",
      "minutes": 10,
      "picture": {"from": "raw.png", "to": "web/sky.webp", "width": 1600, "height": 900, "max_kb": 200}
    },
    {
      "name": "page",
      "agent": "claude",
      "goal": "Show the picture behind the front page, and test that it loads.",
      "files": ["web/front.css", "web/tests/*"],
      "hand_back": ["web/front.css"],
      "minutes": 15
    }
  ]
}
```

- `files` is everything that the worker may create or change. `*` also matches folders.
- `hand_back` names the files that must have changed.
- `picture` is for Codex only and replaces both. The runner crops and resizes `from`, saves it
  as `to` (`.webp` or `.jpg`) under `max_kb`, and deletes `from`.
- `check` is a Bash command for the joined result, limited to 10 minutes unless `check_minutes`
  says otherwise. Parts have no check of their own, because one part may need another. A new
  worktree has no installed packages, so the check must install them.
- One kind of agent writes all the code, so that the other can review it.

## What a worker can do

Each worker gets a detached worktree and a brief with its goal, its files and its time limit.
It sees neither the other parts nor the other workers, with one exception: a picture worker can
read every picture that Codex has generated on this computer, because Codex keeps them in one
folder.

| | Claude | Codex |
| --- | --- | --- |
| Tools | read, search and edit files | a shell and image generation |
| Can write to | its worktree | its worktree |
| Network from its tools | none | none |
| Can start other agents | no | no |

Every worker and the check run in a systemd scope with a memory, processor and time limit, and
anything they leave running is stopped before the result is read. The limits are at the top of
[`run-tasks.py`](../../scripts/hub/run-tasks.py).

## When a part fails

A part fails when it runs out of time, is stopped, changes a file outside its brief, creates a
link, or does not hand back what it should. Parts that are running finish, waiting parts do not start,
and nothing is joined. The runner does not retry.

A failed run keeps its worktrees for reading. Remove each with
`git worktree remove --force <folder>`. If joining failed, also delete the plan's branch before
another run. When the parts were joined but the check fails, the lead fixes the joined worktree
and runs the check again.

## Records

Each run has a folder in `~/agent-hub/runs`, which only the user can read. Keep its contents
out of public repositories: they include the agents' full output.

| File | Holds |
| --- | --- |
| `plan.json`, `run.json` | the plan, and the result of the run and of each check; the session that started it, if there was one: by its name in Claude Code, or by its name in Agent Hub when another agent answers in it; until there is a result, the process that does the run |
| `<part>/record.json` | agent, model, time, tokens, result, and the reason for a failure |
| `<part>/brief.txt`, `report.md` | what the worker was told and what it reported |
| `<part>/part.patch` | what it changed |
| `<part>/stopped` | nothing; it means that somebody asked to stop the worker, and `record.json` says how it ended |
| `<part>/stdout.log` | its full output as it works, one JSON message per line |
| `<part>/stderr.log` | its warnings and errors, as plain text |
| `check.log`, `check-errors.log` | the output of the check |
