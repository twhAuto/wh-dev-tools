# App

The Agent Hub app is a window of its own for working with coding agents. Each project can have any
number of sessions, and all of them can be at work at the same time. A session is a chat with Claude
Code or Codex on this computer, with your login, settings and skills. Work goes on when you close the
window, and also when you start the app again.

## Install it

It needs Linux or WSL with systemd, Python 3.12, Node.js 22.18 or newer, and Claude Code. Run this in
a clone of this repository that stays where it is:

```bash
app/install.sh
```

It builds the page and makes the command `agent-hub` in `~/.local/bin`. After a `git pull`, run it
again, and then `agent-hub restart`.

To remove it, run `agent-hub end` and delete `~/.local/bin/agent-hub`. Your sessions are in
`~/agent-hub/sessions`.

## Open it

| Command | What it does |
| --- | --- |
| `agent-hub` | opens a window in Edge or Chrome, without tabs or address bar |
| `agent-hub address` | shows an address for a browser tab; it works once, within a minute |
| `agent-hub restart` | starts the app again, and opens a window |
| `agent-hub end` | ends the app; sessions at work go on, and the next start shows them again |

The same page runs in both, so you can change between a window and a tab at any time, or use several
at once.

## Use it

**Overview** shows everything that Agent Hub leads as one tree. Each agent stands below the one that
started it, and a click opens it:

| Layer | What it is | Who starts it |
| --- | --- | --- |
| **Session** | a chat with you, in a project | you |
| **Worker** | Claude Code or Codex with one part of a split task, in a worktree of its own | a session, with the [task runner](task-runner.md) |
| **Sub-agent** | a helper inside Claude Code, which works in the folder of its session | a session, or another sub-agent |

The page of a **project** shows the same tree for its own sessions, with those that were never opened
in the app and the repositories inside it. Click the name of a project in the list to open it, and the
rest of its line to fold its sessions. **←** goes back to what you had open before, as do the back
button of your mouse and Alt+←.

Each row says how its agent is doing and for how long. What is at work is always shown. Of those that
are done, the older ones are folded away. Claude, Codex, Antigravity and Grok each have a colour, which
is the same everywhere and always stands beside the name.

**On the left** are the assistant, which leads the work in all projects, and your projects with their
sessions. **+** starts a session, and **Another folder…** starts one anywhere else: a project needs
neither tickets nor Git. A session is listed under the folder in which it started, and repositories
are shown inside the folder that holds them if a session started there.

In each project, the sessions stand under the name of the program in which they were started. The open
session has that name next to its title. It stays the same when you go on with a session in the app:

| Name | Where it was started | What your first message in the app does |
| --- | --- | --- |
| **Agent Hub** | in the app | starts the session, with Claude Code |
| **Claude Code** | in the terminal or VS Code | goes on in that same session, which knows all that was said; you can still open it in the terminal or VS Code |
| **Codex** | in Codex | goes on in that same session, and Codex answers; you can still open it in Codex |

**Continue as Agent Hub session**, above the chat of the last two, starts a new session under **Agent
Hub** instead. The old one stays as it is. From Claude Code, the new one begins as a copy with all that
was said. Claude cannot open a session of Codex, so there it reads the log first.

**In the middle** is the chat. To add pictures to a message, paste them, drop them on the window or
use **Add picture**. Claude sees them and gets them as files, so it can also use one in the project.
Large ones are made smaller first. Below the message you choose the model and how often the session
asks before it changes a file or runs a command. **Allow for this chat** is forgotten when the
session's program ends, and is never written to the settings of a project.

A session of Codex differs in a few points:

- It offers the models of Codex, and begins with the one that it had. It uses your Codex limits.
- **Ask every time** asks before it changes a file, and before most commands. **Ask outside the
  project** lets it work in the project, and asks for the rest, such as the network. A new choice counts
  from your next message on.
- Codex sees your pictures, but does not get them as files.
- It has no notes of its own. Codex remembers what was said.
- What Codex starts by itself is a step in the chat, and not an agent in the tree. What such a helper
  wants to do is still asked in the chat.

**On the right** are the open session with the agents it started, its notes and its files. You can also
open a sub-agent from the step in the chat that started it, and go back with the names above its title.
Workers and sub-agents take no messages. To change something, write to the session that started them.
You can stop a worker on its own, and a sub-agent only with its session.

- A split task belongs to the Claude Code session that started it. Tasks from elsewhere, such as a
  terminal, have a place of their own in the overview.
- In the list on the left, **+2** beside a session means that two more agents are at work for it.
- Before the first message in a folder, the app asks whether you trust it: the settings in a folder can
  run programs without asking. A yes counts for everything inside it. Folders that you trusted in Claude
  Code count as well, except your whole home folder.
- Each session with Claude Code has a folder of its own, with its notes and scratch files. The agent
  keeps the notes short and current, and reads them when it goes on later. It may write there without
  asking.
- When a session needs an answer, the title of the window says how many wait, and your computer tells
  you if you allowed that.
- An open session also shows what VS Code or a terminal does in it, step by step and about a second
  later, or up to five seconds later with Codex. What that program asks is answered there. It
  does not show what the app does until you open the session there again.
- Two programs that go on with the same session can mix up their work. The app asks before it sends a
  message to a session that is open elsewhere.

## Agents and limits

**Agents and limits** shows Claude Code, Codex, Antigravity and Grok: whether each is installed and
signed in, its version and the newest one. A button does the next step that is missing:

| Button | What it does |
| --- | --- |
| **Install**, **Update** | runs the command that its maker gives for this, and then checks that the agent still answers |
| **Sign in** | opens a terminal window in which you sign in, and then says whether it worked; the app never sees the login |

An agent cannot be updated while it is at work in the app or the task runner. Claude Code is compared
with the stable version if you chose that in its settings.

Each agent also shows what you have used of its limits, how fast that rises, and when they start again.
An agent can have several, such as one for the week and one for five hours. If a limit would run out
before it starts again, the app says so. Claude Code, Codex and Antigravity name these numbers
themselves, without a message to a model. Grok shows them only in its own window, with `/usage`.

## What it costs the computer

- The app itself may use 1 GB of memory and two processor cores. It ends when no window was open and
  nothing was at work for ten minutes.
- A session has one program, Claude Code or Codex, which the app ends after 20 minutes without work. A
  command that runs in the background counts as work. The next message starts it again.
- After `agent-hub end`, a program that was at work stays until the next start, also when its work is
  done. Stop a session first if it should not go on.
- Each session, with the commands it runs, has a limit for memory and processor cores, and all sessions
  together have another. When a session needs more memory than that, Linux ends one of its programs,
  and the rest of the computer goes on. What a session starts with the task runner comes on top, with
  the runner's own limits.

The limits are in `~/agent-hub/app.json`. Write only what you want to change, and run
`agent-hub restart`. [`settings.ts`](../../app/server/settings.ts) lists all settings with their
defaults:

```json
{ "memory": 6, "allMemory": 16 }
```

## What it keeps

Everything stays on this computer, in `~/agent-hub`, which only you can read:

| | |
| --- | --- |
| `sessions/<id>/session.json` | its name, folder, model and mode, and which session of Claude Code or Codex it is |
| `sessions/<id>/files` | its notes and scratch files |
| `sessions/<id>/program` | all that a running program reads and writes; the app deletes it when the program has ended |
| `app.json` | your settings, and the folders you trust |
| `usage.jsonl` | what was used of each limit, for 60 days |

The chats of programs that have ended are only in the logs of Claude Code and Codex. Apart from the
agents, the app asks the network for one thing: the newest version of each agent, every six hours and
when you press **Look again**. Folders that the [task records](task-records.md#privacy) leave out are not in the list, except
for sessions that you started or went on with in the app.

## Who can use it

Whoever can talk to the app can run commands as you. So it listens only on this computer, and every
request needs a key. The key is new at each start, and is in no file and no address: a window gets it
for a code that works once, and not for another user of this computer. The app refuses requests from
other web pages, and from other names for this computer.

This does not protect you from a program that already runs as you. It could ask for a code, as the
command `agent-hub` does, but it could also start an agent without the app.

An answer can hold text from anywhere, such as a web page. The page therefore builds everything from
plain text, runs no script but its own, and loads nothing from other addresses.

## Where things are

| | |
| --- | --- |
| `app/server/open.ts`, `main.ts` | the command, and the program behind the window |
| `app/server/web.ts` | who may ask, and everything the page can ask for |
| `app/server/hub.ts` | the sessions, the projects, trust and limits |
| `app/server/chat.ts` | one chat: when its program starts and ends, and what the page sees of it |
| `app/server/claude.ts`, `codex.ts` | what a chat sends to its agent, and what follows from each answer |
| `app/server/program.ts` | the program of a session, which goes on without the app |
| `app/server/workers.ts` | what the task runner wrote down |
| `app/server/helpers.ts` | the sub-agents, from what Claude Code writes down about each |
| `app/server/tools.ts`, `usage.ts` | the agents with their buttons, and their limits |
| `app/page` | the page, in React; `tree.ts` says who started whom, and `places.ts` what is open |
| `app/test`, `app/page/*.test.tsx` | the tests, with stand-ins for the agents |
| `extension/lib`, `extension/media/markdown.js` | what the app shares with the [extension](assistant.md): items, history, and how text is shown |

The program of a session reads from a named pipe and writes to a log. The app writes down what it
sends, with the place in that log. After a restart it reads both again in the same order, and so comes
to the same state. That only works as long as everything a chat shows follows from these two, so the
code that reads a line must not do anything else.

Node.js runs the program from its TypeScript files, without a build. Only the page needs one: after a
change, run `npm run build` in `app`, and `agent-hub restart`. The
[tests](../../README.md#running-the-tests) cost nothing.
