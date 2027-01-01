# Assistant

The assistant is the one agent that you talk to about all projects. You pick a project or an
earlier session beside the chat and say what you want done. It does small work itself, and splits
bigger work between agents with the [task runner](task-runner.md).

It is an add-on for Claude Code (a "mod"), so the chat, the approval of commands and file changes,
and the stop button are those of Claude Code. It works in VS Code and in the terminal.

## Install it

It needs Linux or WSL, Python 3.12, and a clone of this repository that stays where it is: Claude
Code reads the add-on from that folder, and a `git pull` there brings the newest version.

```bash
claude plugin marketplace add ~/path/to/wh-dev-tools
claude plugin install agent-hub@wh-dev-tools
```

New chats have it from then on. `claude plugin uninstall agent-hub@wh-dev-tools` removes it.

## Use it

1. Type `/hub` in a chat. The panel opens, and the assistant gets its rules.
2. Pick a project. To go on with earlier work, pick one of its sessions with **Go on here**.
3. Say what you want done. The assistant learns what you picked together with your message.

**Open** shows a Claude session in a tab of its own. It is there only in VS Code. `/hub off` ends it
in this chat.

A session that wrote to its log in the last five minutes is marked as in use and cannot be picked.
This is how things were when the list was last read, so a chat that is waiting for you, or that was
resumed a moment ago, can still look free. The list is read again just before the assistant learns
what you picked. A pick that is in use by then, or no longer listed, is dropped and the panel says so.

A project is a Git repository, or another folder in which a session started. A session that started
in the folder around a repository is listed under each repository there, because its log does not
say which one it worked on. Folders in `~/agent-hub/skip.txt` are left out, as in the
[task records](task-records.md#privacy).

## What it reads and keeps

- `scripts/hub/list-sessions.py` reads names and folders from the logs of Claude Code and Codex
  when the panel opens, after each answer, on **Refresh** and before the assistant learns of a
  pick. They are kept only in the memory of the chat. Nothing stays running between two readings.
- The assistant gets only the project or session that you pick. For a session it also gets the
  place of the log, and reads the end of it to see where the work stopped.

## Where things are

| | |
| --- | --- |
| `mods/agent-hub/hooks/register.tsx` | the command, the panel, and when the assistant learns what |
| `mods/agent-hub/hooks/words.ts` | the rules and everything else that the assistant reads |
| `scripts/hub/list-sessions.py` | the projects and sessions, as JSON |
| `.claude-plugin/marketplace.json` | what makes this repository installable |

The rules go to the assistant as a message and not into the system prompt, because changing that
would make Claude read the whole chat again at full price. After Claude Code shortens a long chat,
and after `/clear`, they are sent again with your next message.

To try a change, start `claude --plugin-dir mods/agent-hub`. The [tests](../../README.md#running-the-tests)
run the add-on without a model.
