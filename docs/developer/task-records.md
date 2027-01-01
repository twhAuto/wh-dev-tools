# Task records

The task records show what each piece of work took: the agents, the time, the tokens, the
reviews, the CI results, and the places where something went wrong. They cover every project on
the computer, so that problems that keep coming back can be found and the skills improved.

```bash
python3 scripts/hub/task-records.py update         # reads what is new and rewrites the records
python3 scripts/hub/task-records.py show AB-12     # prints one ticket, or a session by its ID
python3 scripts/hub/task-records.py summary        # compares the projects
```

`update` needs Linux with systemd, and `gh` signed in. It runs under the memory and processor
limits at the top of [`task-records.py`](../../scripts/hub/task-records.py) and ends when it is
done. Nothing stays running.

## One record per piece of work

| Work | Record |
| --- | --- |
| For a ticket | `~/agent-hub/records/<prefix>/<ticket>.json`, with its pull requests |
| Any other | `~/agent-hub/records/<project>/<session>.json` |

Both list the commands that committed, with the time and output tokens that led to each. A
command that makes two commits counts once. A pull request belongs to the ticket in its branch
name, or else in its title.

A session can work on several tickets, and its log does not say which. The tool goes by the
worktree, branch or file that the agent's commands name, and by the title of a commit or pull
request. It ignores commands that only look, or that name several tickets. After a message from
the owner it waits for the next name, and work that gets none goes to the session's own record.
**The totals of a session are exact, but its split between tickets is an estimate.**

## Where the facts come from

| Source | Gives |
| --- | --- |
| Logs of Claude Code and Codex | models, time, tokens, commits and signs of trouble |
| `~/battlefield-reviews` | rounds, verdicts and tokens of cross-reviews |
| `~/agent-hub/runs` | the parts that the [task runner](task-runner.md) gave to agents |
| GitHub | pull requests, and whether CI passed for each of their commits |

- **Time** is the time between log entries without the pauses. Sessions that work side by side
  on one ticket share it.
- **Tokens** count once per message. Input includes cached input.
- **Signs of trouble** are failed tool calls, refused ones, and stops by the owner. The messages
  of the owner are counted too, because corrections are among them. Each has the log file and
  line to look at. A failed tool call can be harmless, such as a search that finds nothing.

The first update covers the days before it that `FIRST_DAYS` sets. Later ones go on from there.
Deleting `~/agent-hub/records/state.json` makes the next update a first one again: it reads that
many days anew and drops older sessions and pull requests, and sessions whose logs are gone.
Task runner parts are read from their own records each time, whatever their age.

## Privacy

Records hold counts, names of folders and models, titles of pull requests, and places in logs.
They never hold the text of a message, command or result. Only the user can read them. Keep them
out of public repositories all the same.

To leave out a project, put its folder in `~/agent-hub/skip.txt`, one per line, such as
`~/diary`. Sessions that started there are not read, and the next update deletes what was
recorded of them, including work on tickets. The list covers sessions only: a ticket still gets
its pull requests from GitHub, its reviews and its task runner parts.
