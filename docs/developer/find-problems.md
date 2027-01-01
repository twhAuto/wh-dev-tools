# Finding problems that keep coming back

`find-problems.py` looks through the [task records](task-records.md) for problems that keep coming
back in the agents' work, and proposes a change to a rule or skill for each. It changes nothing
itself: the owner decides, and each change goes through a pull request.

```bash
python3 scripts/hub/find-problems.py run                 # reads what is new and prints a report
python3 scripts/hub/find-problems.py decide P1 accept    # or decline, or fixed once it is merged
```

It needs what the task records need, `claude` on the `PATH` and signed in, and the
`.agents/shared-skills` submodule. Before the first run, write the folders of the projects that it
may read in `~/agent-hub/problems/projects.txt`, one per line, such as `~/src/garden`. A folder
includes everything below it.

## What a run does

1. **Collect.** The script updates the records and takes what is new since the last run: the
   owner's messages with what the agent had said before, refused commands, stops, review reports,
   failed CI runs, and failed commands. Failures of the same kind become one item, and one that
   happened once is left out. Without GitHub the run stops, because it would miss new reviews. The first run covers the days that `FIRST_DAYS` in
   [`task-records.py`](../../scripts/hub/task-records.py) sets.
2. **Read.** Claude gets this text, the rules and skills of the projects, the index of Claude's
   private notes, and the problems noted earlier. It has no tools, so nothing in an old log can
   make it act. What does not fit in one prompt becomes several readings, one after another.
3. **Check.** Each example that Claude gives must quote an item that it was given. The script
   drops the others.
4. **Report.** A problem is reported when it has examples from enough pieces of work, or from
   enough different days. `ENOUGH` and `REPORTED` in
   [`find-problems.py`](../../scripts/hub/find-problems.py) set how many, and how many problems one
   report can hold. Rarer problems stay in the notes, and a later run can add to them.

The script proves that a quote is real, not that it shows the problem. Read the examples before
accepting one.

The run has the memory and processor limits of the task records, and a time limit. Nothing stays
running. If a reading fails, the next run starts again with that reading.

## After a report

| Decision | Effect |
| --- | --- |
| `accept` | Each report lists it until it is fixed |
| `decline` | It is not reported again. `--note` tells Claude why |
| `fixed` | Later reports say whether it was seen again |

An accepted change is made like any other: with a ticket, a draft pull request and a review. A
lesson for every project goes to the shared skills or rules, which are public, so it must hold no
detail of a project. A lesson from one project goes to that project's own rules.

## Files and privacy

Everything is in `~/agent-hub/problems`, which only the user can read:

| File | Holds |
| --- | --- |
| `projects.txt` | the folders that may be read |
| `notes.json` | how far it has read, and every problem with its quotes, places in logs and decision |
| `runs/<run>/report.md` | the report |
| `runs/<run>/reading-<n>/` | Claude's answer and token use |

Unlike the records, notes and reports quote messages and results. Keep them out of public
repositories. The text goes to Claude, including text from sessions and reviews of Codex. A
project in `~/agent-hub/skip.txt` has no session records, so its sessions are never read here.
