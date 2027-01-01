#!/usr/bin/env python3
"""Show the agents' work on one page: who is active, each project, each piece of work, and its problems.

Updates the task records, writes ~/agent-hub/index.html and opens it in the browser. The page needs no
server and no network, and nothing stays running. More is in docs/developer/hub-page.md.
"""
import argparse
from datetime import datetime, timedelta
from html import escape
import json
from pathlib import Path
import secrets
import shutil
from string import Template
import subprocess
import sys
import webbrowser

HERE = Path(__file__).resolve().parent
HUB = Path.home() / 'agent-hub'
PAGE = HUB / 'index.html'
NOTES = HUB / 'problems/notes.json'
ACTIVE = 10  # minutes since the last entry in a log
TROUBLE = ('failed', 'refused', 'stopped')
STATUS = {'reported': 'Waiting for your decision', 'accepted': 'Accepted, not done yet', 'fixed': 'Fixed'}


def when(text):
    return datetime.fromisoformat(text).astimezone()


def date(moment):
    return f'{moment.day} {moment:%b %Y}'


def compact(number):
    for size, unit in ((1e9, 'B'), (1e6, 'M'), (1e3, 'K')):
        if number >= size:
            return f'{number / size:,.1f}{unit}'
    return str(number)


def duration(minutes):
    hours, rest = divmod(minutes, 60)
    return f'{hours} h {rest} min' if hours else f'{rest} min'


def counted(number, one, more):
    return f'{number:,} {one if number == 1 else more}'


def read_work():
    """What the page shows of each record."""
    work = []
    for path in sorted((HUB / 'records').glob('*/*.json')):
        record = json.loads(path.read_text(encoding='utf-8'))
        ticket, pulls = record.get('ticket'), record['pull_requests']
        named = [pull['title'] for pull in sorted(pulls, key=lambda pull: pull['opened']) if pull.get('title')]
        title = named[-1].removeprefix(f'{ticket}: ') if named else ''
        tokens = record['tokens'].values()
        work.append({
            'project': f'{path.parent.name} tickets' if ticket else record['project'],
            'name': ticket or f'Session {record["session"][:8]}', 'title': title, 'agents': record['agents'],
            # A ticket can have pull requests and no session.
            'last': when(record['last'] or max(pull['merged'] or pull['opened'] for pull in pulls)) if record['last'] or pulls else None,
            'first': when(record['first']) if record['first'] else None,
            'sessions': [(item['agent'], when(item['last'])) for item in record['sessions'] if item['last']],
            'minutes': record['active_minutes'],
            'models': record['tokens'], 'commits': len(record['commits']), 'pulls': pulls, 'parts': record['runner_parts'],
            'trouble': sum(record['counts'][kind] for kind in TROUBLE), 'messages': record['counts']['message'],
            'counts': record['counts'],
            **{key: sum(used[key] for used in tokens) for key in ('input', 'cached_input', 'output')}})
    return work


def active_now(work, made):
    cards = []
    for item in sorted(work, key=lambda item: -item['output']):
        active = [(agent, last) for agent, last in item['sessions'] if made - last <= timedelta(minutes=ACTIVE)]
        if not active:
            continue
        minutes = max(0, round((made - max(last for _, last in active)).total_seconds() / 60))
        cards.append(f'''<div class="card"><strong><span class="dot"></span>{escape(item['name'])}</strong>
<span>{escape(item['title'])}</span>
<p class="quiet">{escape(item['project'])}, {escape(' and '.join(sorted({agent for agent, _ in active})))}</p>
<dl><dt>Last active</dt><dd>{counted(minutes, 'minute', 'minutes') + ' ago' if minutes else 'just now'}</dd>
<dt>Time so far</dt><dd>{duration(item['minutes'])}</dd><dt>Output tokens so far</dt><dd>{compact(item['output'])}</dd></dl></div>''')
    return f'<div class="now">{"".join(cards)}</div>' if cards else '<p class="quiet">No agent was active.</p>'


def bar(value, largest, text, kind=''):
    width = round(80 * value / largest) if largest else 0
    return f'<td><span class="bar {kind}" style="width:{width}px"></span>{text}</td>'


def project_rows(work):
    projects = {}
    for item in work:
        total = projects.setdefault(item['project'], dict.fromkeys(
            ('minutes', 'output', 'trouble', 'input', 'cached_input', 'commits', 'pulls', 'messages'), 0))
        for key in total:
            total[key] += len(item[key]) if key == 'pulls' else item[key]
    largest = {key: max((total[key] for total in projects.values()), default=0) for key in ('minutes', 'output', 'trouble')}
    rows = []
    for name, total in sorted(projects.items(), key=lambda pair: -pair[1]['output']):
        numbers = (compact(total['input']), f'{total["cached_input"] / max(1, total["input"]):.0%}',
                   *(f'{total[key]:,}' for key in ('commits', 'pulls', 'messages')))
        rows.append(f'<tr><td class="name">{escape(name)}</td>'
                    + bar(total['minutes'], largest['minutes'], f'{total["minutes"] / 60:,.1f}')
                    + bar(total['output'], largest['output'], compact(total['output']))
                    + bar(total['trouble'], largest['trouble'], f'{total["trouble"]:,}', 'trouble')
                    + ''.join(f'<td class="number">{number}</td>' for number in numbers) + '</tr>')
    return '\n'.join(rows), sorted(projects)


def pull_line(pull):
    repository, number = escape(pull['repository']), pull['number']
    reviews = ', '.join(f'{review["reviewer"]} round {review["round"]}: '
                        f'{(review["verdict"] or review["status"] or "no result").replace("_", " ").lower()}'
                        for review in pull['reviews'])
    return (f'<li><a href="https://github.com/{repository}/pull/{number}" rel="noreferrer">{repository.split("/")[-1]} #{number}</a> '
            f'{escape(pull.get("title") or "")} ({escape(pull["state"])}). CI passed {pull["ci"]["passed"]}, failed {pull["ci"]["failed"]}.'
            + (f' Reviews: {escape(reviews)}.' if reviews else '') + '</li>')


def work_rows(work):
    rows = []
    for item in sorted(work, key=lambda item: item['last'].timestamp() if item['last'] else 0, reverse=True):
        facts = [f'{escape(model)}: {compact(used["input"])} input ({compact(used["cached_input"])} cached), {compact(used["output"])} output'
                 for model, used in item['models'].items()]
        facts.append(', '.join(f'{item["counts"][kind]:,} {kind}' for kind in TROUBLE)
                     + f', {counted(item["messages"], "message", "messages")} from you')
        facts += [f'Task runner, {escape(str(part["part"]))}: {escape(str(part["agent"]))}, {escape(str(part["result"]))}' for part in item['parts']]
        about = ''.join(f'<li>{fact}</li>' for fact in facts) + ''.join(pull_line(pull) for pull in item['pulls'])
        cells = (('wide', item['name'], f'<details><summary><b>{escape(item["name"])}</b> {escape(item["title"])}</summary><ul>{about}</ul></details>'),
                 ('', ' '.join(item['agents']), escape(', '.join(item['agents'])) or '-'),
                 ('', item['last'].timestamp() if item['last'] else 0, f'{date(item["last"])}, {item["last"]:%H:%M}' if item['last'] else '-'),
                 ('number', item['minutes'], duration(item['minutes'])), ('number', item['output'], compact(item['output'])),
                 ('number', item['commits'], f'{item["commits"]:,}'), ('number', len(item['pulls']), f'{len(item["pulls"]):,}'),
                 ('number', item['trouble'], f'{item["trouble"]:,}'))
        rows.append(f'<tr data-project="{escape(item["project"])}">' + ''.join(
            f'<td class="{kind}" data-sort="{escape(str(key))}">{text}</td>' for kind, key, text in cells) + '</tr>')
    return '\n'.join(rows)


def problem_cards():
    """The problems that find-problems.py reported, with what the owner decided."""
    problems = json.loads(NOTES.read_text(encoding='utf-8'))['problems'] if NOTES.exists() else {}
    cards = []
    for status, label in STATUS.items():
        for name, problem in problems.items():
            if problem['status'] != status:
                continue
            examples = problem['examples']
            places = len({example['work'] for example in examples})
            quotes = {example['work']: example for example in reversed(examples)}.values()
            listed = ''.join(f'<li>{date(when(example["time"]))}, {escape(example["work"])}: “{escape(example["quote"])}”</li>'
                             for example in sorted(quotes, key=lambda example: example['time'])[:6])
            cards.append(f'''<div class="card problem"><b>{escape(name)}: {escape(problem['title'])}</b><span class="status {status}">{label}</span>
<p>{escape(problem['what'])}</p>
<details><summary>Seen {counted(len(examples), 'time', 'times')} in {counted(places, 'piece', 'pieces')} of work. Examples and proposed change</summary>
<ul>{listed}</ul><p><b>Rule today:</b> {escape(problem['rule'])}</p><p><b>Change in {escape(problem['file'])}:</b></p>
<blockquote>{escape(problem['change'])}</blockquote></details></div>''')
    unreported = sum(problem['status'] == 'seen' for problem in problems.values())
    if unreported:
        cards.append(f'<p class="quiet">Noted and not reported yet: {unreported}.</p>')
    return '\n'.join(cards) or '<p class="quiet">None reported. find-problems.py looks for them.</p>'


def write_page():
    made, work = datetime.now().astimezone(), read_work()
    if not work:
        raise ValueError('There are no records to show')
    projects, names = project_rows(work)
    first = min((item['first'] for item in work if item['first']), default=None)
    page = Template((HERE / 'hub-page.html').read_text(encoding='utf-8')).substitute(
        nonce=secrets.token_urlsafe(16), made=f'{date(made)}, {made:%H:%M}', minutes=ACTIVE, now=active_now(work, made),
        since=f'Sessions are recorded since {date(first)}. ' if first else '', projects=projects, problems=problem_cards(),
        choices=''.join(f'<option>{escape(name)}</option>' for name in names), work=work_rows(work))
    draft = PAGE.with_name(PAGE.name + '.new')
    draft.touch(mode=0o600)
    draft.write_text(page, encoding='utf-8')
    draft.replace(PAGE)


def open_page():
    """Open the page, in the browser of Windows when this runs in WSL."""
    if shutil.which('explorer.exe') and shutil.which('wslpath'):
        place = subprocess.run(['wslpath', '-w', str(PAGE)], capture_output=True, text=True, check=True).stdout.strip()
        subprocess.run(['explorer.exe', place])  # its exit code says nothing
    else:
        webbrowser.open(PAGE.as_uri())


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--no-open', action='store_true', help='update the records and the page without opening it')
    args = parser.parse_args()
    if subprocess.run([sys.executable, str(HERE / 'task-records.py'), 'update']).returncode:
        sys.exit('The records could not be updated, so the page was not written')
    try:
        write_page()
        print(f'The page is {PAGE}')
        if not args.no_open:
            open_page()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))


if __name__ == '__main__':
    main()
