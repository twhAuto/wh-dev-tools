# App

The Agent Hub app is a window of its own for working with coding agents. Each project can have any
number of sessions, and all of them can be at work at the same time. A session is a chat with Claude
Code, Codex, Antigravity or Grok on this computer, with your login, settings and skills. Work goes on
when you close the window, and also when you start the app again.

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

**Overview** is the main page: your [projects](#projects), and below them everything that Agent Hub leads
as one tree. Each agent stands below the one that started it, and a click opens it:

| Layer | What it is | Who starts it |
| --- | --- | --- |
| **Session** | a chat with you, in a project | you |
| **Worker** | Claude Code or Codex with one part of a split task, in a worktree of its own | a session, with the [task runner](task-runner.md) |
| **Sub-agent** | a helper inside Claude Code, which works in the folder of its session | a session, or another sub-agent |

The page of a **project** shows the same tree for its own sessions, with those that were never opened
in the app and the repositories inside it. Beside it is what is
[open in the project](#see-what-is-open-in-a-project). Click a name in the list on the left to open its
page, and the rest of its line to fold its sessions. **←**, beside the title of each page, goes back to
what you had open before, as do the back button of your mouse and Alt+←.

Each row says how its agent is doing and for how long. What is at work is always shown. Of those that
are done, the older ones are folded away. Claude, Codex, Antigravity and Grok each have a colour, which
is the same everywhere and always stands beside the name. A session that you started in the app has the
colour of Agent Hub at its edge, whichever agent answers in it.

Sessions that are at work in Claude Code or Codex itself, in a terminal or in VS Code, count as well and name
that program. The app looks every five seconds while a window is open. Claude Code also says there when it
needs your answer; Codex only says when a task starts and ends. A session that you started there a moment ago
can take two minutes to get into the list. **Look again** finds it at once.

**On the left** are the assistant and your projects with their sessions. **+** starts a session.

The assistant leads the work in all projects, so it is in none of them. It works in a folder of its own,
`~/agent-hub/assistant`, unless `assistantFolder` in the [settings](#what-it-costs-the-computer) names another
one. An assistant session keeps the folder in which it started, and **+** starts a new one.

It is told which projects you have added. Claude, Codex and Antigravity may also work in those whose folder
you trust, which you are asked with the first message of a session there. In the others, and with Grok in all
of them, it can do only what its mode allows outside its folder. When you change your projects or trust one
more, it hears of it with the next message that you send while it is not at work.

In each project and repository, the sessions stand under the name of the program in which they were started. The open
session has that name next to its title. It stays the same when you go on with a session in the app:

| Name | Where it was started | What your first message in the app does |
| --- | --- | --- |
| **Agent Hub** | in the app | starts the session, with the agent that you chose |
| **Claude Code** | in the terminal or VS Code | goes on in that same session, which knows all that was said; you can still open it in the terminal or VS Code |
| **Codex** | in Codex | goes on in that same session, and Codex answers; you can still open it in Codex |

**Continue as Agent Hub session**, above the chat of the last two, starts a new session under **Agent
Hub** instead, in which any agent can answer. The old one stays as it is.

**In the middle** is the chat. Below the message you choose who answers, and how often that one asks.
You can write while the agent is at work: the message joins the work, or is answered right after it.
**Stop** ends only what the agent is doing. A message that Claude has not taken up yet is next.

Pictures are shown where they belong: those that you sent, those that an agent looked at or got from a tool,
and those that it shows you in an answer. A click makes one larger. They can be PNG, JPEG, GIF or WebP files of
up to 20 MB on this computer. A picture on the internet stays a link. You can ask an agent to show you one: it
knows how, except in a session that was started in Codex.

### Projects

A project is a folder that you add, on the main page or with **Add a project…** in the list. It needs neither
tickets nor Git. The app finds the repositories in it, up to five levels below, and lists each inside the
project. You can start a session in the project itself and in each repository.

- What is inside a repository belongs to it. So a project that is a repository itself holds no others.
- The search does not go into folders that are links, hidden, or hold no work of yours, such as
  `node_modules`. A repository whose `.git` is a link is found like any other. The search runs every two
  minutes while a window is open, and when you press **Look again**. It stops after 5,000 folders, and the
  main page then says so.
- If you also add a repository or folder inside a project, it has a place of its own beside that project.
- **Remove** only takes a project out of the list. Its folder and its sessions stay, and come back when you
  add it again.

The app sorts all sessions into the projects, also those from Claude Code and Codex. Each belongs to the
repository or else the project that holds its folder, and one in a worktree to the repository of that
worktree, unless you added the worktree itself or a folder in it as a project. To list an open session
elsewhere, choose another project or repository above its chat. That changes only the list: the session
still works in the same folder, and keeps its log.

**Other sessions** holds those from folders outside all projects. You can open them there, and move them into
a project. The app suggests their folders when you add a project.

The list shows what was used in the last 30 days: every session that you used in the app, and those among the
latest eight of each repository that you used only in Claude Code or Codex. A folder outside a repository
counts like one. You find older ones in Claude Code and Codex.

### Choose who answers

The first button below the message names the agent and its model. In a session of Agent Hub, its menu has
a tab for each agent, with its models and how much of its limits is used. A session that was started in
Claude Code or Codex stays one, so its menu only has the models of that agent.

You can choose another agent at any time while the session is not at work. Before the first message, it
just takes over. Later, it goes on in a new session, and the one that you leave stays as it is. The new one
knows what was said: the same Claude or Codex starts from a copy, and every other agent first reads the
log.

### Choose how often it asks

| Mode | What the agent does | Who knows it |
| --- | --- | --- |
| **Manual** | asks before edits and most commands | all |
| **Accept edits** | edits the files of the project without asking | Claude, Antigravity |
| **Plan** | makes a plan before it edits | Claude, Antigravity |
| **Auto** | does what it judges lower-risk, and asks for or blocks the rest | all |

Each session starts in **Auto**, also one from Claude Code or Codex that you go on with in the app for the
first time. To change that, set `mode` in the [settings](#what-it-costs-the-computer) to `manual`,
`acceptEdits` or `plan`. Where an agent does not know the mode, it starts in **Manual**. **Allow for this
chat** is forgotten when the session's program ends, and is never written to the settings of a project.

The agents decide themselves what they ask, so the same mode differs a little. The menu says what it means
for each:

- **Codex** works freely inside the project in **Auto**, and asks for the rest, such as the network. In
  **Manual** it also asks before it writes its notes.
- **Antigravity** follows its own permission settings in **Manual**. They can let it edit files without
  asking.
- **Grok** stops its work when you do not allow a step, unless you write a reason.

With all but Claude, a new mode or model counts from your next message on, and Grok takes a new mode
only when it is not at work. Antigravity and Grok take no message while a question of theirs is open.

### Attach files

Paste files and pictures, drop them on the window, or use **+**. Those of one message can have about 20 MB
together. The agent sees a picture at once; large ones are made smaller first. Any other file is saved in
the folder of the session, and the agent reads it there. Click its name in the chat to open it. Claude also
gets pictures as files, so it can use one in the project.

### See what is open in a project

The page of a project lists the open pull requests and tickets of the project and of all repositories in it.
The page of a repository lists only its own. Each has a link to the page where you work on it. The app
changes neither of them.

- **Pull requests** are those of the GitHub repository that the folder has as its `origin`. Those that are
  ready come first, then the drafts, each with its checks and whether it has conflicts. A project without
  a repository on GitHub has no such list.
- **Tickets** come from a Notion database. **Choose where they are** shows the databases that you can see,
  and the app remembers your choice for this project or repository. A list that several repositories share
  is there once, with their names. A ticket is open unless its status says that it is done. Work under way
  comes first, and a status such as Backlog or On Hold is folded. The app finds out by itself which columns
  hold the status, the ID and the priority: the status is a column of that type or a select named Status,
  and the priority a select named Priority.

The lists follow within a minute, and at once when you come back to the window. One that cannot be read
says why and keeps what was known. Nothing is asked while the window is hidden or shows something else, and
no model is used. The lists need GitHub's command `gh` and Notion's command `ntn`, which
[Agents and limits](#agents-and-limits) shows below the agents.

### Look at the files of a project

**Files** on the page of a project or repository shows its folders, and a click opens a file beside them. What
an agent changes is there about three seconds later. The app changes no file itself: **Open in VS Code** opens
the file where you can edit it.

It shows texts of up to 1 MB and PNG, JPEG, GIF and WebP pictures of up to 20 MB, and says so when a file is
something else. Of a folder, it shows at most 2,000 entries, without `.git`. A link that leads out of your
projects is not followed.

### Look at the work

**On the right** are the open session with the agents it started, its notes and its files. You can also
open a sub-agent from the step in the chat that started it, and go back with the names above its title.
Workers and sub-agents take no messages. To change something, write to the session that started them.
You can stop a worker on its own, and a sub-agent only with its session.

- A split task belongs to the session that started it. Tasks from elsewhere, such as a terminal, have a
  place of their own in the overview.
- Only Claude Code tells the app about its sub-agents. What the other agents start by themselves is a step
  in the chat. What such a helper wants to do is still asked there.
- In the list on the left, a dot beside a session means that it is at work, needs your answer or has something
  new for you. The words beside it say which. **+2** means that two more agents are at work for it.
- Before the first message in a folder, the app asks whether you trust it: the settings in a folder can
  run programs without asking. A yes counts for everything inside it. Folders that you trusted in Claude
  Code count as well, except your whole home folder.
- Each session has a folder of its own, with its notes, its scratch files and what you attached. The agent
  keeps the notes short and current, and reads them when it goes on later. Only a session that was started
  in Codex has no notes: Codex remembers what was said.
- When a session needs an answer, the title of the window says how many wait, and your computer tells
  you if you allowed that.
- An open session of Claude Code or Codex also shows what VS Code or a terminal does in it, step by step
  and about a second later, or up to five seconds later with Codex. What that program asks is answered
  there. It does not show what the app does until you open the session there again.
- Two programs that go on with the same session can mix up their work. The app asks before it sends a
  message to a session that is open elsewhere.

## Agents and limits

**Agents and limits** shows Claude Code, Codex, Antigravity and Grok: whether each is installed and
signed in, its version and the newest one. A button does the next step that is missing:

| Button | What it does |
| --- | --- |
| **Install**, **Update** | runs the command that its maker gives for this, and then checks that the agent still answers |
| **Sign in** | opens a terminal window in which you sign in, and then says whether it worked; the app never sees the login |

The same buttons are there for Notion's `ntn`. Without a keychain on the computer, which is usual under WSL,
`ntn` can keep your sign-in only in a file that nobody else can read, `~/.config/notion/auth.json`, so the
app always uses that. The sign-in lets a program do in Notion what you can do. GitHub's `gh` is
installed and updated as [its page](https://cli.github.com) says, and the app only offers to sign in.

The app reads pull requests with your own sign-in to GitHub. Some computers have a script named `gh` that
signs agents in as a bot and hands everything else on to the real command. The app looks past such a script,
and the agents still use it. If the computer has no other `gh`, the app uses the script, too, and shows only
what the bot can see.

An agent cannot be updated while it is at work in the app or the task runner. Claude Code is compared
with the stable version if you chose that in its settings.

Each agent also shows what you have used of its limits, how fast that rises, and when they start again.
An agent can have several, such as one for the week and one for five hours. If a limit would run out
before it starts again, the app says so. Claude Code, Codex and Antigravity name these numbers
themselves, without a message to a model. Grok shows them only in its own window, with `/usage`.

## What it costs the computer

- The app itself may use 1 GB of memory and two processor cores. It ends when no window was open and
  nothing was at work for ten minutes.
- A session has one program, its agent, which the app ends after 20 minutes without work. A command that
  runs in the background counts as work. The next message starts it again.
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
| `sessions/<id>/session.json` | its name, folder, model and mode, and which session of its agent it is |
| `sessions/<id>/files` | its notes and scratch files, and in `attached` the files from you |
| `pictures` | the pictures that tools gave to the agents in the chats that are open; the app deletes them when it starts and ends |
| `sessions/<id>/chat.md` | what was said with Antigravity or Grok, once another agent goes on with it |
| `sessions/<id>/program` | all that a running program reads and writes; the app deletes it when the program has ended |
| `app.json` | your settings, your projects, where the tickets of each are, which sessions you moved, and the folders you trust |
| `usage.jsonl` | what was used of each limit, for 60 days |

Apart from that, the chats of programs that have ended are only in the logs of the agents. Besides the
agents, the app asks the network for two things: what is open in the project whose page you look at, and
the newest version of each command, every six hours and when you press **Look again**. It then also asks
GitHub and Notion whether you are still signed in. The sessions of folders that the
[task records](task-records.md#privacy) leave out are not in the list, except for those that you started or
went on with in the app. A repository among them is listed with its name and folder if it is in a project
that you added.

## Who can use it

Whoever can talk to the app can run commands as you. So it listens only on this computer, and every
request needs a key. The key is new at each start, and is in no file and no address: a window gets it
for a code that works once. The app refuses requests from other web pages, and from other names for
this computer.

On Linux, the code does not work for another user of the computer. Under WSL, the app cannot tell one
Windows account from another. Somebody who is signed in to the same Windows with an account of their own,
and learns the code before your window has used it, gets in. So do not use the app under WSL on a computer
that you share with people you do not trust.

This does not protect you from a program that already runs as you. It could ask for a code, as the
command `agent-hub` does, but it could also start an agent without the app.

An answer can hold text from anywhere, such as a web page. The page therefore builds everything from
plain text, runs no script but its own, and loads nothing from other addresses.

## Where things are

| | |
| --- | --- |
| `app/server/open.ts`, `main.ts` | the command, and the program behind the window |
| `app/server/web.ts` | who may ask, and everything the page can ask for |
| `app/server/hub.ts` | the sessions and the projects they are in, trust and limits |
| `app/server/projects.ts` | the search for repositories, and which project a session belongs to |
| `app/server/chat.ts` | one chat: when its program starts and ends, and what the page sees of it |
| `app/server/files.ts` | the folders and files of a project, and which of them may be read |
| `app/server/pictures.ts` | the pictures from tools and files; the chat only names them, and the page asks for each when it is in sight |
| `app/server/claude.ts`, `codex.ts`, `acp.ts` | what a chat sends to its agent, and what follows from each answer; Antigravity and Grok both speak the Agent Client Protocol |
| `app/server/rpc.ts` | what Codex, Antigravity and Grok have in common: requests that get an answer |
| `app/shared/modes.ts` | the modes that each agent knows |
| `app/server/program.ts` | the program of a session, which goes on without the app |
| `app/server/workers.ts` | what the task runner wrote down |
| `app/server/helpers.ts` | the sub-agents, from what Claude Code writes down about each |
| `app/server/elsewhere.ts` | what Claude Code and Codex do outside the app |
| `app/server/tools.ts`, `usage.ts` | the agents and services with their buttons, and the limits of the agents |
| `app/server/services.ts`, `github.ts`, `tickets.ts` | what GitHub and Notion say about a project; another ticket system gets an entry in `SYSTEMS` in `tickets.ts` |
| `app/page` | the page, in React; `tree.ts` says who started whom, and `places.ts` what is open |
| `app/test`, `app/page/*.test.tsx` | the tests, with stand-ins for the agents and services |
| `extension/lib`, `extension/media/markdown.js` | what the app shares with the [extension](assistant.md): items, history, and how text is shown |

The program of a session reads from a named pipe and writes to a log. The app writes down what it
sends, with the place in that log. After a restart it reads both again in the same order, and so comes
to the same state. That only works as long as everything a chat shows follows from these two, so the
code that reads a line must not do anything else.

Node.js runs the program from its TypeScript files, without a build. Only the page needs one: after a
change, run `npm run build` in `app`, and `agent-hub restart`. The
[tests](../../README.md#running-the-tests) cost nothing.
