# Task runner

The task runner splits one task between agents, so that each part goes to the agent that
suits it. For example, Codex draws a picture while Claude writes the page that shows it. The
runner starts the workers, decides whether each part passed, and joins the parts on one
branch. It never commits, pushes or merges.

## Steps

1. **The lead writes the plan.** The lead is the agent that the user works with. It finds the
   ticket, splits the task, and fixes every detail that the parts share, such as file names,
   sizes and folders.
2. **The runner does the parts.** At most two workers run at once.
3. **The runner joins them** in a worktree on the plan's branch, staged but not committed, and
   runs the plan's check there.
4. **The lead finishes.** It reads the whole change and looks at the parts together, because
   no worker saw the other's. It then commits the change, opens one draft pull request and has
   it cross-reviewed by the agent that did not write the code. A person merges it.

```bash
python3 scripts/hub/run-tasks.py plan.json --repo ../autonomous_battlefield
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
- `check` runs in Bash on the joined result, for 10 minutes unless `check_minutes` says
  otherwise. It is the only test run, because one part may need another. A new worktree has no
  installed packages, so the check must install them.
- One kind of agent writes all the code, so that the other can review it.

## What a worker can do

Each worker gets a detached worktree and a brief with its goal, its files and its time limit.
It sees neither the other parts nor the other workers.

| | Claude | Codex |
| --- | --- | --- |
| Tools | read, search and edit files | a shell and image generation |
| Can write to | its worktree | its worktree |
| Network from its tools | none | none |
| Can start other agents | no | no |

Every worker and the check run in a systemd scope with a memory, processor and time limit, and
anything they leave running is stopped before the result is read. The limits are at the top of
[`run-tasks.py`](../../scripts/hub/run-tasks.py).

The check is different: it runs the joined code with the user's own access, as running the
tests by hand would. `files` should therefore leave out anything that the check runs and the
task does not need to change, such as build scripts and package lists.

## When a part fails

A part fails when it runs out of time, changes a file outside its brief, creates a link, or
does not hand back what it should. Parts that are running finish, waiting parts do not start,
and nothing is joined. The runner does not retry.

A failed run keeps its worktrees for reading. Remove each with
`git worktree remove --force <folder>`. If only the check failed, the joined worktree is on
the branch and the lead can finish the work there.

## Records

Each run has a folder in `~/agent-hub/runs`, which only the user can read. Keep its contents
out of public repositories: they include the agents' full output.

| File | Holds |
| --- | --- |
| `plan.json`, `run.json` | the plan, and the result of the whole run |
| `<part>/record.json` | agent, model, time, tokens, result, and the reason for a failure |
| `<part>/brief.txt`, `report.md` | what the worker was told and what it reported |
| `<part>/part.patch` | what it changed |
| `<part>/stdout.log`, `stderr.log` | its full output |
| `check.log`, `check-errors.log` | the output of the check |
