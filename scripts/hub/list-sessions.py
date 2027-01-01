#!/usr/bin/env python3
"""List the projects on this computer and their latest Claude Code and Codex sessions, as JSON.

The Agent Hub assistant shows the list beside its chat. Names and folders are read from the logs each
time and stored nowhere. How the assistant uses them is in docs/developer/assistant.md.
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import time

HERE = Path(__file__).resolve().parent
DAYS = 30
SESSIONS = 8  # for each project
IN_USE = 5 * 60  # a log that changed this recently belongs to a session that is still at work
TAIL = 256 * 1024  # Claude Code repeats the name of a session all through its log
WORKTREE = re.compile(r'gitdir: (.+)/\.git/worktrees/[^/]+\s*')


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), HERE / f'{name}.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


records = load('task-records')


def is_repository(folder):
    """Whether this is the main folder of a repository. An empty `.git` folder makes none."""
    return os.path.isfile(folder / '.git/HEAD')  # also False for a folder that may not be read


def project(folder):
    """The main folder of the repository that the folder is in, or the folder when it is in none."""
    folder = Path(folder)
    while not folder.is_dir():  # a worktree that was removed
        folder = folder.parent
    for place in (folder, *folder.parents):
        if is_repository(place):
            return place
        if (place / '.git').is_file():
            worktree = WORKTREE.fullmatch((place / '.git').read_text(encoding='utf-8'))
            # The repository of a worktree can be gone too, for example because it was moved.
            return Path(worktree[1]) if worktree and is_repository(Path(worktree[1])) else place
    return folder


def repositories(folder):
    """The repositories directly in a folder that is none itself, such as one that holds all projects."""
    return [] if is_repository(folder) else [place for place in folder.iterdir() if is_repository(place)]


def last_git_use(repository):
    """When Git last changed something in the repository or in one of its worktrees."""
    logs = [repository / '.git/logs/HEAD', *repository.glob('.git/worktrees/*/logs/HEAD')]
    return max((log.stat().st_mtime for log in logs if log.exists()), default=0)


def claude_name(log):
    """The name that the owner gave the session, or else the one that Claude Code gave it."""
    with log.open('rb') as file:
        file.seek(max(0, log.stat().st_size - TAIL))
        lines = file.read().splitlines()
    names = {}
    for line in lines:
        if b'-title"' in line:
            try:
                entry = json.loads(line)
                names[entry['type']] = entry.get('customTitle') or entry.get('aiTitle')
            except (KeyError, TypeError, ValueError):
                continue  # cut off at the start, or another line that mentions a title
    return names.get('custom-title') or names.get('ai-title')


def codex_names():
    index = records.CODEX_LOGS.parent / 'session_index.jsonl'
    names = {}
    for line in index.read_text(encoding='utf-8').splitlines() if index.exists() else []:
        try:
            entry = json.loads(line)
            names[entry['id']] = entry['thread_name']
        except (KeyError, TypeError, ValueError):
            continue
    return names


def sessions(since, skipped, keep):
    """The sessions that a person started and used since then, and the one to keep, by project."""
    names, found = codex_names(), {}
    logs = [('claude', log) for log in records.CLAUDE_LOGS.glob('*/*.jsonl')]
    logs += [('codex', log) for log in records.CODEX_LOGS.rglob('*.jsonl')]
    for agent, path in logs:
        last = path.stat().st_mtime
        log = records.open_log(agent, path) if last >= since or keep and keep in path.name else None
        if not log or log.helper or skipped(log.folder) or Path(log.folder).is_relative_to('/tmp'):
            continue
        if agent == 'codex' and log.session not in names:  # a review or a worker, which has no name
            continue
        place = project(log.folder)
        if not skipped(place):  # a worktree can be outside the folder of its repository
            found.setdefault(place, []).append({
                'agent': agent, 'id': log.session, 'name': names.get(log.session), 'folder': log.folder,
                'log': str(path), 'last': last})
    return found


def latest(found, keep):
    """The latest sessions, and the one to keep when it is not among them."""
    found = sorted(found, key=lambda session: session['last'], reverse=True)
    return found[:SESSIONS] + [session for session in found[SESSIONS:] if session['id'] == keep]


def projects(now, keep=None):
    """The projects, latest first, each with the sessions that may have worked on it."""
    skipped = records.skip_list()
    own = sessions(now - DAYS * records.DAY, skipped, keep)
    used = {place: max(session['last'] for session in found) for place, found in own.items()}
    for place in own:
        for repository in repositories(place):
            if not skipped(repository):
                used[repository] = max(used.get(repository, 0), last_git_use(repository))
    shown = []
    for place, last in sorted(used.items(), key=lambda item: item[1], reverse=True):
        # A session that started in the folder around a repository may have worked on the repository.
        around = own.get(place.parent, []) if is_repository(place) else []
        twin = any(other != place and other.name == place.name for other in used)
        shown.append({'name': f'{place.parent.name}/{place.name}' if twin else place.name or str(place),
                      'folder': str(place), 'last': last, 'sessions': [dict(session) for session in latest(own.get(place, []) + around, keep)]})
    named = {}
    for session in (session for entry in shown for session in entry['sessions']):
        if session['agent'] == 'claude' and session['log'] not in named:
            named[session['log']] = claude_name(Path(session['log']))
        session['name'] = session['name'] or named.get(session['log'])
        session['in_use'] = now - session['last'] < IN_USE
    return shown


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--keep', metavar='ID', help='a session to list even when it is not among the latest')
    print(json.dumps({'projects': projects(time.time(), parser.parse_args().keep)}))


if __name__ == '__main__':
    main()
