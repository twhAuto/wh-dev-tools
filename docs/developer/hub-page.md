# Agent Hub page

The page shows the [task records](task-records.md) in the browser: which agents were active in the
last minutes, every project side by side, the problems that keep coming back, and each piece of
work with its pull requests, reviews and CI results.

```bash
python3 scripts/hub/hub-page.py             # updates the records, writes the page and opens it
python3 scripts/hub/hub-page.py --no-open   # does the same without opening it
```

It needs what the task records need. In WSL it opens the browser of Windows.

- **It shows one moment.** The page says when it was made, and does not change until the command
  runs again. Nothing stays running.
- **Active** means that a log got a new entry in the minutes that `ACTIVE` in
  [`hub-page.py`](../../scripts/hub/hub-page.py) sets. An agent that waits for an answer drops out
  after that time, and so does one in a long step that logs nothing. Cross-reviews and workers of
  the task runner are not listed while they run.
- **Time and tokens** are those of all sessions on a piece of work, and have the limits that the
  [task records](task-records.md#one-record-per-piece-of-work) describe. What cross-reviews and the
  task runner used is only in the records.
- **Problems** come from `~/agent-hub/problems/notes.json`, which the [problem finder](find-problems.md)
  writes. Without that file the page says that none were reported. Declined problems are not
  shown.

The page is `~/agent-hub/index.html`, which only the user can read. It is one file without a
server, and the browser may not load or send anything for it. It quotes messages and names
projects, so keep it out of public places.
