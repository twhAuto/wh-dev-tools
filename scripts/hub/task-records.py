#!/usr/bin/env python3
"""Record what each piece of work took: time, tokens, reviews, CI results and signs of trouble.

`update` reads what is new in the logs of Claude Code and Codex, in the reviews and on GitHub, and
rewrites the records. `show` prints one record and `summary` compares them. A piece of work is a
ticket, or a session that named none. Records hold counts and the places of log lines, never text
from a log. What is recorded and how is in docs/developer/task-records.md.
"""
import argparse
from copy import deepcopy
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time

HOME = Path.home()
HUB = HOME / 'agent-hub'
RECORDS = HUB / 'records'
SKIP = HUB / 'skip.txt'
REVIEWS = HOME / 'battlefield-reviews'
CLAUDE_LOGS = HOME / '.claude/projects'
CODEX_LOGS = Path(os.environ.get('CODEX_HOME', HOME / '.codex')) / 'sessions'
# The repositories whose pull requests belong to each kind of ticket.
REPOSITORIES = {'AB': ('twhAuto/autonomous_battlefield', 'twhAuto/ordinalfrontier-infra'),
                'AH': ('twhAuto/wh-dev-tools', 'twhAuto/wh-agent-skills')}
LIMITS = ('MemoryMax=1G', 'MemorySwapMax=0', 'CPUQuota=100%')
DAY = 24 * 60 * 60
FIRST_DAYS = 30
PAUSE = 5 * 60  # a longer gap between two log entries is not work
SESSION, OPEN = '', '?'  # work that names no ticket, and work that may still name one
TOKENS = ('input', 'cached_input', 'output')
SIGNS = ('failed', 'refused', 'stopped', 'message')
PREFIXES = '|'.join(REPOSITORIES)
# A ticket in the name of a branch or worktree, such as feat/ab-12-sky or wh-dev-tools-ah-3.
WORK_NAME = re.compile(rf'(?:^|[/-])({PREFIXES.lower()})-(\d+)(?!\d)', re.MULTILINE)
TITLE = re.compile(rf'\b(?:{PREFIXES})-\d+')
GIT = r'git(?:\s+-[cC]\s+\S+)*\s+'
# Parts of a command that say nothing about the work being done: text for a file or another program,
# and Git commands that only look.
HERE_TEXT = re.compile(r'(<<-?\s*(["\']?)(\w+)\2[^\n]*)\n.*?^\s*\3$', re.MULTILINE | re.DOTALL)
LOOK = re.compile(rf'\b{GIT}(?:branch|diff|log|ls-files|ls-tree|rev-list|rev-parse|show|status)\b[^;&|\n]*')
QUOTED = re.compile(r"""'[^']*'|"(?:\\.|[^"\\])*\"""")
# Where a command starts: on a new line or after another one, perhaps behind settings or with its folder.
START = r'(?:^|[;&|(]|\b(?:do|then|else)\s)\s*(?:\w+=\S*\s+)*(?:\S*/)?'
SHELLS = ('bash', 'dash', 'sh', 'zsh')
COMMIT = re.compile(rf'{START}{GIT}commit(?![\w-])', re.MULTILINE)
PULL = re.compile(rf'{START}gh\s+pr\s+create\b', re.MULTILINE)
SUBJECT = re.compile(rf'\b(?:{PREFIXES})-\d+(?=: )')  # as the title of a commit or pull request starts
VERDICT = re.compile(r'\b(AGREED|CHANGES_REQUESTED|NEEDS_USER_DECISION)\b')
PULLS = '''query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 25, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title headRefName state createdAt mergedAt updatedAt additions deletions changedFiles
        commits(last: 100) { nodes { commit { oid statusCheckRollup { state } } } }
      }
    }
  }
}'''


def seconds(text):
    return datetime.fromisoformat(text).timestamp()


def iso(moment):
    return datetime.fromtimestamp(moment, timezone.utc).isoformat(timespec='seconds')


def ticket(text):
    """The ticket that a branch, folder or command names. Naming several says nothing about the work."""
    named = {f'{prefix}-{number}'.upper() for prefix, number in WORK_NAME.findall(LOOK.sub(' ', HERE_TEXT.sub(r'\1', text)))}
    return named.pop() if len(named) == 1 else None


def runs(what, command):
    """Whether the command runs this, rather than mentions it in a search or in text for a file."""
    return bool(what.search(QUOTED.sub('quoted', HERE_TEXT.sub(r'\1', command))))


def new_part():
    return {'tokens': {}, 'spans': [], 'commits': [], 'signs': [], 'since_commit': {'output': 0, 'seconds': 0}}


def add_tokens(total, tokens):
    for model, counts in tokens.items():
        used = total.setdefault(model, dict.fromkeys(TOKENS, 0))
        for key in TOKENS:
            used[key] += counts[key]


class Log:
    """What one log file has told so far. It is saved, so the next update goes on from there."""

    def __init__(self, agent, folder, session, helper):
        self.agent, self.folder, self.session, self.helper = agent, folder, session, helper
        self.offset = self.line = 0
        self.unreadable = 0
        self.time = 0
        self.home = ticket(folder) or SESSION  # the work of a session that names no other
        self.work = self.home
        self.timed = None  # the work that the last entry's time went to
        self.model = 'unknown'
        self.message = {}  # the last message of Claude, which can take several lines
        self.commits = []  # the commit commands that have no result yet
        self.parts = {}

    @classmethod
    def saved(cls, fields):
        log = cls.__new__(cls)
        log.__dict__.update(fields)
        return log

    def part(self):
        return self.parts.setdefault(self.work, new_part())

    def name(self, command, file=''):
        """Go over to the ticket that a command or file path names, if it names one."""
        subjects = set(SUBJECT.findall(command)) if runs(COMMIT, command) or runs(PULL, command) else set()
        named = subjects.pop() if len(subjects) == 1 else ticket(f'{command}\n{file}')
        if named:
            self.settle(named)
            self.work = named

    def settle(self, work):
        """Add what was done since the owner's message, before any ticket was named, to this work."""
        open_part = self.parts.pop(OPEN, None)
        if open_part:
            part = self.parts.setdefault(work, new_part())
            # What was done for this work before the message led to the first commit after it.
            following = (open_part['commits'] or [open_part['since_commit']])[0]
            for key, value in part['since_commit'].items():
                following[key] += value
            part['since_commit'] = open_part['since_commit']
            add_tokens(part['tokens'], open_part['tokens'])
            for key in ('spans', 'commits', 'signs'):
                part[key] += open_part[key]
            self.timed = work if self.timed == OPEN else self.timed

    def owner_message(self):
        """The owner may have asked for something else, so wait for the next name of a ticket."""
        self.settle(self.home)
        self.work = self.timed = OPEN
        self.part()['spans'].append([self.time, self.time])
        self.sign('message')

    def settled_parts(self):
        """The parts as they are so far. Work that may still name a ticket counts for the session."""
        log = deepcopy(self)
        log.settle(log.home)
        return {work: part for work, part in log.parts.items() if part['tokens'] or part['signs'] or part['commits']
                or any(last > first for first, last in part['spans'])}

    def spend_time(self, moment):
        part, gap = self.part(), moment - self.time
        if gap < 0:
            return
        if gap > PAUSE:
            part['spans'].append([moment, moment])
        else:
            if self.timed == self.work:
                part['spans'][-1][1] = moment
            else:
                part['spans'].append([self.time, moment])
            part['since_commit']['seconds'] += gap
        self.time, self.timed = moment, self.work

    def spend_tokens(self, model, counts):
        part = self.part()
        add_tokens(part['tokens'], {model: counts})
        part['since_commit']['output'] += counts['output']

    def sign(self, kind):
        self.part()['signs'].append({'kind': kind, 'time': self.time, 'line': self.line})

    def commit(self):
        part = self.part()
        part['commits'].append({'time': self.time, 'line': self.line, **part['since_commit']})
        part['since_commit'] = {'output': 0, 'seconds': 0}


def read_claude(log, entry):
    kind = entry.get('type')
    if kind == 'attachment':  # a message that the owner sent while the agent was working
        attachment = entry['attachment']
        if attachment.get('type') == 'queued_command' and (attachment.get('origin') or {}).get('kind') == 'human':
            log.spend_time(seconds(entry['timestamp']))
            log.owner_message()
        return
    if kind not in ('assistant', 'user'):
        return
    message = entry['message']
    content = message.get('content') or []
    blocks = [{'type': 'text', 'text': content}] if isinstance(content, str) else content
    if kind == 'assistant':
        for block in blocks:
            if block.get('type') == 'tool_use':
                command = str(block['input'].get('command', ''))
                # Only these: other fields can hold text that mentions a ticket.
                log.name(command, str(block['input'].get('file_path', '')))
                if runs(COMMIT, command):
                    log.commits.append(block['id'])
        log.spend_time(seconds(entry['timestamp']))
        usage = message.get('usage')
        if usage and not message['model'].startswith('<'):  # <synthetic>: not from a model
            cached = usage.get('cache_read_input_tokens') or 0
            counts = {'input': usage['input_tokens'] + (usage.get('cache_creation_input_tokens') or 0) + cached,
                      'cached_input': cached, 'output': usage['output_tokens']}
            # Each line of a message repeats its token use so far, so count only what was added.
            before = log.message if log.message.get('id') == message['id'] else dict.fromkeys(TOKENS, 0)
            log.spend_tokens(message['model'], {key: max(0, counts[key] - before[key]) for key in TOKENS})
            log.message = {'id': message['id'], **{key: max(counts[key], before[key]) for key in TOKENS}}
        return
    log.spend_time(seconds(entry['timestamp']))
    results = [block for block in blocks if block.get('type') == 'tool_result']
    for block in results:
        failed = bool(block.get('is_error'))
        if block['tool_use_id'] in log.commits:
            log.commits.remove(block['tool_use_id'])
            if not failed:
                log.commit()
        if failed:
            decision = (entry.get('permissionDecision') or {}).get('decision')
            by_owner = "The user doesn't want to proceed" in json.dumps(block.get('content'))
            log.sign('refused' if decision == 'reject' or by_owner else 'failed')
    if not results:
        text = ''.join(block.get('text', '') for block in blocks if block.get('type') == 'text')
        if text.startswith('[Request interrupted'):
            log.sign('stopped')
        elif (entry.get('origin') or {}).get('kind') == 'human':
            log.owner_message()


def codex_command(item):
    command = item['command'] if item['type'] == 'CommandExecution' else ''
    if isinstance(command, list):  # a script for a shell, or a program with its arguments
        script = Path(command[0]).name in SHELLS and command[1:2] in (['-c'], ['-lc'])
        command = command[2] if script else shlex.join(command)
    return command


def read_codex(log, entry):
    kind, payload = entry.get('type'), entry.get('payload') or {}
    if kind == 'turn_context':
        log.model = payload['model']
    elif kind == 'token_usage_record':
        log.spend_time(seconds(entry['timestamp']))
        usage = payload['usage']
        log.spend_tokens(payload.get('model') or log.model, {
            'input': usage['input_tokens'], 'cached_input': usage['cached_input_tokens'], 'output': usage['output_tokens']})
    elif payload.get('type') == 'turn_aborted':
        log.spend_time(seconds(entry['timestamp']))
        if payload.get('reason') == 'interrupted':
            log.sign('stopped')
    elif payload.get('type') == 'item_completed':
        item = payload['item']
        command = codex_command(item)
        changes = item.get('changes') if item['type'] == 'FileChange' else None
        log.name(command, '\n'.join(changes if isinstance(changes, dict) else []))
        log.spend_time(seconds(entry['timestamp']))
        if item['type'] == 'UserMessage' and not log.helper:
            log.owner_message()
        elif item.get('status') in ('failed', 'declined'):
            log.sign('failed' if item['status'] == 'failed' else 'refused')
        elif runs(COMMIT, command):
            log.commit()


READERS = {'claude': read_claude, 'codex': read_codex}


def open_log(agent, path):
    """A new log, or None when nothing in the file says yet which folder the session works in."""
    with path.open('rb') as file:
        for raw in file:
            try:
                entry = json.loads(raw)
            except ValueError:
                return None
            if agent == 'codex':
                meta = entry.get('payload') or {}
                if not meta.get('cwd'):
                    return None
                return Log(agent, meta['cwd'], meta.get('session_id') or meta['id'], isinstance(meta.get('source'), dict))
            if entry.get('cwd'):
                helper = path.parent.name == 'subagents'
                return Log(agent, entry['cwd'], path.parents[1].name if helper else path.stem, helper)
    return None


def read_log(path, log, since):
    """Read the complete lines that were added since the last time. Return how many bytes that was."""
    start = log.offset
    with path.open('rb') as file:
        file.seek(start)
        for raw in file:
            if not raw.endswith(b'\n'):
                break  # it is still being written
            log.offset += len(raw)
            log.line += 1
            try:
                entry = json.loads(raw)
                if entry.get('timestamp') and seconds(entry['timestamp']) >= since:
                    READERS[log.agent](log, entry)
            except (AttributeError, KeyError, TypeError, ValueError):
                log.unreadable += 1
    return log.offset - start


def read_logs(logs, since, skipped):
    """Bring the saved logs up to date. Logs that are gone keep what they told."""
    for name in [name for name, log in logs.items() if skipped(log.folder)]:
        del logs[name]
    total = 0
    for agent, folder in (('claude', CLAUDE_LOGS), ('codex', CODEX_LOGS)):
        for path in sorted(folder.rglob('*.jsonl')):
            status, log = path.stat(), logs.get(str(path))
            if log and status.st_size == log.offset or not log and status.st_mtime < since:
                continue
            if not log or status.st_size < log.offset:  # a shorter file is a different one
                log = open_log(agent, path)
                if not log or skipped(log.folder):
                    continue
            total += read_log(path, log, since)
            logs[str(path)] = log
    return total


def skip_list():
    """Say whether a folder is in, or below, one that the owner does not want recorded."""
    lines = SKIP.read_text(encoding='utf-8').splitlines() if SKIP.exists() else []
    folders = [Path(line.strip()).expanduser() for line in lines if line.strip() and not line.startswith('#')]
    return lambda folder: any(Path(folder).is_relative_to(skipped) for skipped in folders)


def read_pulls(pulls, read, since):
    """Fetch the pull requests that changed since the last time."""
    for repository in (name for names in REPOSITORIES.values() for name in names):
        # A day more, because a result of CI does not count as a change of the pull request.
        oldest, started = max(since, read.get(repository, 0) - DAY), time.time()
        owner, name = repository.split('/')
        after = None
        while True:
            command = ['gh', 'api', 'graphql', '-f', f'query={PULLS}', '-f', f'owner={owner}', '-f', f'name={name}']
            answer = subprocess.run(command + (['-f', f'after={after}'] if after else []),
                                    capture_output=True, text=True, timeout=60)
            if answer.returncode:
                raise ValueError(f'{repository}: {answer.stderr.strip()[:200]}')
            page = json.loads(answer.stdout)['data']['repository']['pullRequests']
            recent = [pull for pull in page['nodes'] if seconds(pull['updatedAt']) >= oldest]
            for pull in recent:
                pulls[f'{repository}#{pull["number"]}'] = pull_record(repository, pull)
            if len(recent) < len(page['nodes']) or not page['pageInfo']['hasNextPage']:
                break
            after = page['pageInfo']['endCursor']
        read[repository] = started


def pull_record(repository, pull):
    branch, title = ticket(pull['headRefName']), set(TITLE.findall(pull['title']))
    results = {'passed': [], 'failed': []}
    for node in pull['commits']['nodes']:
        state = (node['commit']['statusCheckRollup'] or {}).get('state')
        if state in ('SUCCESS', 'FAILURE', 'ERROR'):
            results['passed' if state == 'SUCCESS' else 'failed'].append(node['commit']['oid'])
    return {'repository': repository, 'number': pull['number'], 'title': pull['title'],
            'ticket': branch or (title.pop() if len(title) == 1 else None),
            'state': pull['state'].lower(), 'opened': pull['createdAt'], 'merged': pull['mergedAt'],
            'files': pull['changedFiles'], 'lines_added': pull['additions'], 'lines_deleted': pull['deletions'],
            'ci': {'passed': len(results['passed']), 'failed': len(results['failed']),
                   'failed_commits': results['failed']}}


def read_reviews():
    """The reviews of each pull request, from the folders that cross-review leaves."""
    reviews = {}
    for path in sorted(REVIEWS.glob('*/metadata.json')):
        data = json.loads(path.read_text(encoding='utf-8'))
        pull = re.fullmatch(r'https://github\.com/([^/]+/[^/]+)/pull/(\d+)', data.get('pr_url') or '')
        if not pull:
            continue
        report = path.with_name('review.md')
        verdicts = VERDICT.findall(report.read_text(encoding='utf-8')) if report.exists() else []
        usage = data.get('usage') or {}
        reviews.setdefault(f'{pull[1]}#{pull[2]}', []).append({
            'reviewer': data.get('reviewer'), 'model': data.get('model'), 'round': data.get('review_round'),
            'started': data.get('started_at'), 'status': data.get('status'), 'verdict': verdicts[-1] if verdicts else None,
            'tokens': {key: usage.get(f'{key}_tokens') for key in TOKENS}, 'folder': str(path.parent)})
    return reviews


def project(folder):
    """A name for the folder that a session started in. A worktree belongs to its project."""
    path = Path(re.split(r'/(?:\.claude/)?\.?worktrees/', folder)[0])
    if path.is_relative_to(HOME):
        parts = path.relative_to(HOME).parts
    else:
        parts = path.parts[1:2] if path.is_relative_to('/tmp') else path.parts[1:]
    return '-'.join(parts) or 'home'


def active_minutes(spans):
    """The time covered by the spans, where time that two sessions share counts once."""
    total = end = 0
    for first, last in sorted(spans):
        total += max(0, last - max(first, end))
        end = max(end, last)
    return round(total / 60)


def build(state):
    """Every record, by its place in the records folder."""
    records = {}

    def record(place, **about):
        return records.setdefault(place, {
            **about, 'agents': [], 'first': None, 'last': None, 'active_minutes': 0, 'tokens': {}, 'sessions': [],
            'commits': [], 'pull_requests': [], 'runner_parts': [], 'counts': dict.fromkeys(SIGNS, 0), 'signs': []})

    def of_ticket(ticket):
        return record(f'{ticket.split("-")[0]}/{ticket}', ticket=ticket)

    spans = {}
    main = {log.session: log.folder for log in state['logs'].values() if not log.helper}
    for path, log in state['logs'].items():
        for work, part in log.settled_parts().items():
            if work != SESSION:
                place, found = f'{work.split("-")[0]}/{work}', of_ticket(work)
            else:
                name = project(main.get(log.session, log.folder))
                place = f'{name}/{log.session}'
                found = record(place, project=name, session=log.session)
            found['agents'] = sorted({*found['agents'], log.agent})
            found['sessions'].append({'agent': log.agent, 'session': log.session, 'helper': log.helper,
                                      'folder': main.get(log.session, log.folder), 'log': path,
                                      'last': iso(max(last for _, last in part['spans'])) if part['spans'] else None})
            add_tokens(found['tokens'], part['tokens'])
            found['commits'] += [{'time': iso(commit['time']), 'log': path, 'line': commit['line'],
                                  'output_tokens': commit['output'], 'minutes': round(commit['seconds'] / 60)}
                                 for commit in part['commits']]
            for sign in part['signs']:
                found['counts'][sign['kind']] += 1
                found['signs'].append({'kind': sign['kind'], 'time': iso(sign['time']), 'log': path, 'line': sign['line']})
            spans.setdefault(place, []).extend(part['spans'])
    for place, parts in spans.items():
        records[place] |= {'first': iso(min(parts)[0]), 'last': iso(max(last for _, last in parts)),
                           'active_minutes': active_minutes(parts)}
        for key in ('commits', 'signs'):
            records[place][key].sort(key=lambda item: item['time'])
    reviews = read_reviews()
    for name, pull in state['pulls'].items():
        if pull['ticket']:
            of_ticket(pull['ticket'])['pull_requests'].append({**pull, 'reviews': reviews.get(name, [])})
    for path in sorted(HUB.glob('runs/*/*/record.json')):
        part = json.loads(path.read_text(encoding='utf-8'))
        if re.fullmatch(TITLE, part['ticket']):
            usage = part.get('usage') or {}
            of_ticket(part['ticket'])['runner_parts'].append({
                **{key: part.get(key) for key in ('run', 'part', 'agent', 'model', 'result', 'seconds')},
                'tokens': {key: usage.get(f'{key}_tokens') for key in TOKENS}})
    return records


def write(path, value):
    path.parent.mkdir(mode=0o700, exist_ok=True)
    draft = path.with_name(path.name + '.new')
    draft.write_text(json.dumps(value, indent=1) + '\n', encoding='utf-8')
    draft.replace(path)


def update():
    """Return whether the records are complete, which they are not without GitHub."""
    started, place = time.monotonic(), RECORDS / 'state.json'
    state = (json.loads(place.read_text(encoding='utf-8')) if place.exists() else
             {'since': time.time() - FIRST_DAYS * DAY, 'logs': {}, 'pulls': {}, 'pulls_read': {}})
    state['logs'] = {name: Log.saved(fields) for name, fields in state['logs'].items()}
    size, complete = read_logs(state['logs'], state['since'], skip_list()), True
    try:
        read_pulls(state['pulls'], state['pulls_read'], state['since'])
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        print(f'GitHub could not be read, so pull requests may be out of date. {error}', file=sys.stderr)
        complete = False
    records = build(state)
    for name, value in records.items():
        write(RECORDS / f'{name}.json', value)
    for path in RECORDS.glob('*/*.json'):  # for example, after an addition to the skip list
        if f'{path.parent.name}/{path.stem}' not in records:
            path.unlink()
            if not any(path.parent.iterdir()):
                path.parent.rmdir()
    write(place, {**state, 'logs': {name: vars(log) for name, log in state['logs'].items()}})
    unreadable = sum(log.unreadable for log in state['logs'].values())
    loose = sum(not pull['ticket'] for pull in state['pulls'].values())
    print(f'{len(records)} records in {RECORDS}. Read {size / 1e6:,.1f} MB of new log lines '
          f'in {time.monotonic() - started:.0f} s.')
    if loose:
        print(f'Pull requests that name no ticket, or several, and are in no record: {loose}.')
    if unreadable:
        print(f'Log lines that had an unknown form and were not counted: {unreadable}.', file=sys.stderr)
    return complete


def limited(script, *arguments, options=()):
    """Start this command again in a systemd scope, so that it cannot slow the computer down."""
    if os.environ.get('AGENT_HUB_LIMITED') != 'yes':
        environment = {'XDG_RUNTIME_DIR': f'/run/user/{os.getuid()}', **os.environ, 'AGENT_HUB_LIMITED': 'yes'}
        os.execvpe('systemd-run', ['systemd-run', '--user', '--scope', '--quiet', '--nice=10',
                                   *[f'--property={limit}' for limit in LIMITS], *options, '--',
                                   sys.executable, str(Path(script).resolve()), *arguments], environment)


def limited_update():
    limited(__file__, 'update')
    HUB.mkdir(mode=0o700, exist_ok=True)
    RECORDS.mkdir(mode=0o700, exist_ok=True)
    with (RECORDS / 'lock').open('w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError('Another update is running') from None
        return update()


def saved_records():
    records = {path: json.loads(path.read_text(encoding='utf-8')) for path in sorted(RECORDS.glob('*/*.json'))}
    if not records:
        raise ValueError('There are no records yet. Run: task-records.py update')
    return records


def add_up(record, key):
    return sum(counts[key] for counts in record['tokens'].values())


def show(name):
    whole = TITLE.fullmatch(name.upper())  # AB-1 must not find AB-12
    found = [(path, record) for path, record in saved_records().items()
             if (path.stem == name.upper() if whole else path.stem.startswith(name))]
    if len(found) != 1:
        raise ValueError(f'{len(found)} records have the name {name}, or start with it')
    (path, record), = found
    counts = record['counts']
    print(f'{path.stem}: {record["active_minutes"]} active minutes from {record["first"]} to {record["last"]}')
    print(f'Sessions: {len({item["session"] for item in record["sessions"]})} ({", ".join(record["agents"])}), '
          f'{len(record["commits"])} commits')
    for model, used in record['tokens'].items():
        print(f'Tokens, {model}: {used["input"]:,} input ({used["cached_input"]:,} cached), {used["output"]:,} output')
    for pull in record['pull_requests']:
        print(f'Pull request {pull["repository"]}#{pull["number"]}: {pull["state"]}, {pull["files"]} files, '
              f'+{pull["lines_added"]} -{pull["lines_deleted"]}, CI {pull["ci"]["passed"]} passed '
              f'{pull["ci"]["failed"]} failed')
        for review in pull['reviews']:
            print(f'  Review by {review["reviewer"]}, round {review["round"]}: {review["verdict"] or review["status"]}')
    for part in record['runner_parts']:
        print(f'Task runner, {part["part"]}: {part["agent"]}, {part["result"]} after {part["seconds"]} s')
    print(f'Signs: {counts["failed"]} failed tool calls, {counts["refused"]} refused, {counts["stopped"]} stopped. '
          f'Messages from the owner: {counts["message"]}')
    print(f'The log line of each sign is in {path}')


def summary():
    rows = {}
    for path, record in saved_records().items():
        rows.setdefault(path.parent.name, []).append(record)
    titles = ('records', 'hours', 'input', 'cached', 'output', 'commits', 'PRs', 'reviews', 'CI fail', 'failed',
              'refused', 'stopped', 'messages')
    width = max(len(name) for name in [*rows, 'project'])
    print(f'{"project":<{width}}' + ''.join(f'{title:>9}' for title in titles))
    for name, records in sorted(rows.items(), key=lambda row: -sum(add_up(record, 'output') for record in row[1])):
        pulls = [pull for record in records for pull in record['pull_requests']]
        tokens = {key: sum(add_up(record, key) for record in records) for key in TOKENS}
        values = (len(records), f'{sum(record["active_minutes"] for record in records) / 60:.1f}',
                  f'{tokens["input"] / 1e6:,.0f}M', f'{tokens["cached_input"] / max(1, tokens["input"]):.0%}',
                  f'{tokens["output"] / 1e6:,.2f}M', sum(len(record['commits']) for record in records), len(pulls),
                  sum(len(pull['reviews']) for pull in pulls), sum(pull['ci']['failed'] for pull in pulls),
                  *(sum(record['counts'][kind] for record in records) for kind in SIGNS))
        print(f'{name:<{width}}' + ''.join(f'{value:>9}' for value in values))
    print('Hours that two records share count in both. Tokens of reviews and the task runner are only in the records.')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('update', help='read what is new and rewrite the records')
    command = commands.add_parser('show', help='print one record')
    command.add_argument('name', help='a ticket, or the start of a session ID')
    commands.add_parser('summary', help='compare the records by project')
    args = parser.parse_args()
    try:
        if args.command == 'update':
            limited_update()
        elif args.command == 'show':
            show(args.name)
        else:
            summary()
    except (OSError, ValueError) as error:
        sys.exit(str(error))


if __name__ == '__main__':
    main()
