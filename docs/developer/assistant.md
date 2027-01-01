# Assistant

Agent Hub is a VS Code extension with a chat of its own. In it you talk to the assistant, the one
agent that leads the work in all projects: it does small work itself, and splits bigger work between
agents with the [task runner](task-runner.md). Beside the chat are the workers of split tasks, and your
projects with their earlier sessions. Each opens in a tab of its own.

Every chat is a session of Claude Code on this computer, with your login, settings and skills. The
extension starts the newest one it finds: the `claude` command, or the one inside the Claude Code
extension for VS Code. An older one does not know the newest models.
Sessions from the terminal and from the Claude Code extension go on here too. To go on in the
terminal, hover over a session in the list: it shows the command.

## Install it

It needs Linux or WSL with systemd, Python 3.12, Node.js 22 or newer, and Claude Code. Run this in
VS Code's own terminal, in a clone of this repository that stays where it is:

```bash
extension/install.sh
```

Then run **Developer: Reload Window**. VS Code keeps a copy of the extension, but takes the scripts
and guides from the clone. After a `git pull`, install it again, in a new terminal: one that was open
when the window was reloaded can have lost its connection to VS Code. The script says so if it has.

To remove it, run `code --uninstall-extension wh-dev-tools.agent-hub`.

## Use it

Click the Agent Hub icon in the left bar.

| In the list | What a click does |
| --- | --- |
| **Assistant** | opens the lead chat, where it stopped last time; the button beside it starts a new one |
| **Workers** | shows the latest tasks that were split, also those started in a terminal; it opens by itself when a task starts |
| a worker | shows what it was told, and what it says and does while it works |
| an open chat | shows it, also when you closed its tab while it was at work |
| a project | shows its sessions; **+** starts a new chat in its main folder |
| a Claude session | goes on with it, in the folder it was in |
| a Codex session | starts a Claude chat that reads the log of the session first |

- Before the first message in a folder, the extension asks whether you trust it: the Claude Code
  settings of a folder can run programs without asking. A yes counts for everything inside it, and the
  folders that are open in VS Code count as trusted.
- A chat asks before it changes a file or runs a command. **Allow for this chat** is forgotten when
  the chat's program ends, and is never written to the settings of a project. The list below the chat
  sets how often it asks.
- The last menu below the chat lists every model that Claude Code offers you. A choice counts for this
  chat.
- When a chat needs an answer and you are not looking at it, a message appears, and the icon shows
  how many are waiting.
- A worker takes no messages, because its brief holds all it may do. To change something, write to the
  chat that started the task. **Stop** ends the worker, and then nothing of the task is joined.
- A chat goes on when you close its tab, and ends with VS Code. Its next message takes it up again.
- Two chats that go on with the same session can mix up their work. The extension asks before it sends
  a message to a session that is open in another window or terminal. In the list, a session is marked
  as in use when it wrote to its log in the last five minutes.

A project is a Git repository, or another folder in which a session started. A session that started
in the folder around a repository is listed under each repository there, because its log does not
say which one it worked on.

The settings are under **Agent Hub** in VS Code. They belong to the computer, so that a project
cannot change them.

## What it costs the computer

When you open the first chat in a window, Claude Code starts for a second or two to name its models.
That sends no message, so it costs no tokens. Otherwise nothing runs until you send the first message.
Each chat then has one Claude Code program, which ends after 20 minutes without work. A command that runs in the background counts as work.
While workers are at work, the extension reads their files once a second.

A chat and the commands it runs share a limit for memory and processor cores, and all chats together
may use twice that. If that second limit cannot be set, a message says so, and each chat still has its
own. When a chat needs more memory than its limit, Linux ends one of its programs, and the rest of the
computer goes on. What a chat starts with the [task runner](task-runner.md) comes on top: each worker, and
the check of the joined result, has the limits of the runner.

## What it reads and keeps

- `scripts/hub/list-sessions.py` reads names and folders from the logs of Claude Code and Codex when
  the list is opened and on **Refresh**. Folders in `~/agent-hub/skip.txt` are left out, as in the
  [task records](task-records.md#privacy).
- An earlier session is shown from the end of its log, and a worker from the
  [records of the task runner](task-runner.md#records).
- Claude Code's own list of running sessions says whether a session is open elsewhere.
- VS Code keeps which session is the assistant's, the folders you trust, and for each open tab its
  session, folder, name and the message you were writing. The chats themselves are only in the logs of
  Claude Code.

## Where things are

| | |
| --- | --- |
| `extension/extension.js` | the list, the chats, and when to ask or tell you something |
| `extension/lib/tab.js` | the tab of a chat or worker, and what its links open |
| `extension/lib/chat.js` | one chat: starts Claude Code, sends messages and answers, sets the limits |
| `extension/lib/worker.js`, `runs.js` | the tab of a worker, and what the task runner wrote down |
| `extension/lib/hub.js` | the assistant's rules, and what comes from the clone |
| `extension/lib/items.js`, `history.js` | what a chat or worker shows, live and from an earlier log |
| `extension/media` | the page of a chat or worker |
| `scripts/hub/list-sessions.py` | the projects and sessions, as JSON |

The extension talks to Claude Code as Anthropic's Agent SDK does: one JSON message per line, in both
directions. It uses no packages, so there is nothing to build.

An answer can hold text from anywhere, such as a web page. The page therefore builds everything from
plain text, runs no script but its own two, and loads nothing from the network. A link opens only a
web page or a file.

To try a change, install it again and reload the window. The
[tests](../../README.md#running-the-tests) use stand-ins for Claude Code and VS Code.
