#!/usr/bin/env python3
"""The task records count work once, under the right name, and hold no text. All logs here are made up."""
from datetime import datetime, timedelta, timezone
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
TOOL = [sys.executable, str(ROOT / 'scripts/hub/task-records.py')]
START = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(days=2)
STAND_INS = {
    # Notes the limits and runs the command.
    'systemd-run': """#!/bin/sh
while [ "$1" != -- ]; do echo "$1" >> "$HOME/limits"; shift; done
shift
exec "$@"
""",
    # Answers with the pull requests that the test wrote for a repository.
    'gh': """#!/bin/sh
[ -e "$HOME/gh-fails" ] && echo "not signed in" >&2 && exit 1
for word; do case "$word" in name=*) file="$HOME/pulls-${word#name=}.json" ;; esac; done
[ -e "$file" ] && exec cat "$file"
echo '{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}'
""",
}
SECRET = 'correct-horse-battery'


def at(minutes):
    return (START + timedelta(minutes=minutes)).isoformat().replace('+00:00', 'Z')


class Session:
    """Writes one made-up log of Claude Code."""

    def __init__(self, test, name='s1', folder='garden', helper=None):
        self.cwd = str(test.home / folder)
        place = test.home / '.claude/projects/any'
        self.path = place / name / 'subagents' / f'{helper}.jsonl' if helper else place / f'{name}.jsonl'
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.calls = 0

    def add(self, minutes, kind, **fields):
        entry = {'type': kind, 'timestamp': at(minutes), 'cwd': self.cwd, **fields}
        with self.path.open('a') as file:
            file.write(json.dumps(entry) + '\n')
        return self

    def says(self, minutes, text=SECRET, **fields):
        return self.add(minutes, 'user', message={'content': text}, **{'origin': {'kind': 'human'}, **fields})

    def answers(self, minutes, output=10, name=None, uses=(), **usage):
        self.calls += 1
        return self.add(minutes, 'assistant', message={
            'id': name or f'm{self.calls}', 'model': 'claude-test', 'content': [{'type': 'text', 'text': SECRET}, *uses],
            'usage': {'input_tokens': 1, 'output_tokens': output, **usage}})

    def runs(self, minutes, command, output=10, error=False, result=SECRET, **fields):
        """A command in one line and its result in the next, a minute later."""
        self.answers(minutes, output, uses=[{'type': 'tool_use', 'id': f't{self.calls}', 'name': 'Bash',
                                             'input': {'command': command}}])
        return self.add(minutes + 1, 'user', message={'content': [
            {'type': 'tool_result', 'tool_use_id': f't{self.calls - 1}', 'is_error': error, 'content': result}]}, **fields)


class TaskRecordsTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        (self.home / 'bin').mkdir()
        for name, text in STAND_INS.items():
            (self.home / 'bin' / name).write_text(text)
            (self.home / 'bin' / name).chmod(0o755)
        self.records = self.home / 'agent-hub/records'

    def tool(self, *arguments, fails=None):
        result = subprocess.run([*TOOL, *arguments], capture_output=True, text=True, timeout=60,
                                env={'PATH': f'{self.home}/bin:{os.environ["PATH"]}', 'HOME': str(self.home)})
        output = result.stdout + result.stderr
        self.assertEqual(bool(fails), bool(result.returncode), output)
        self.assertNotIn('Traceback', output)
        if fails:
            self.assertRegex(output, fails)
        return output

    def update(self):
        return self.tool('update')

    def record(self, place):
        return json.loads((self.records / f'{place}.json').read_text())

    def places(self):
        return sorted(f'{path.parent.name}/{path.stem}' for path in self.records.glob('*/*.json'))

    def output(self, place):
        return self.record(place)['tokens']['claude-test']['output']

    def pull(self, repository, number, branch, *results, title='A title', merged=None):
        commits = [{'commit': {'oid': f'c{i}', 'statusCheckRollup': {'state': state} if state else None}}
                   for i, state in enumerate(results)]
        node = {'number': number, 'title': title, 'headRefName': branch, 'state': 'MERGED' if merged else 'OPEN',
                'createdAt': at(0), 'mergedAt': merged, 'updatedAt': at(9), 'additions': 5, 'deletions': 2,
                'changedFiles': 3, 'commits': {'nodes': commits}}
        path = self.home / f'pulls-{repository}.json'
        page = (json.loads(path.read_text()) if path.exists() else
                {'data': {'repository': {'pullRequests': {'pageInfo': {'hasNextPage': False}, 'nodes': []}}}})
        page['data']['repository']['pullRequests']['nodes'].append(node)
        path.write_text(json.dumps(page))

    # A session in a project without tickets

    def test_tokens_of_a_message_count_once(self):
        session = Session(self)
        session.answers(0, 5, 'm', cache_read_input_tokens=90, cache_creation_input_tokens=9)
        session.answers(0, 5, 'm', cache_read_input_tokens=90, cache_creation_input_tokens=9)
        session.answers(1, 30, 'm', cache_read_input_tokens=90, cache_creation_input_tokens=9)
        session.answers(2, 7, 'n')
        self.update()
        self.assertEqual({'input': 101, 'cached_input': 90, 'output': 37},
                         self.record('garden/s1')['tokens']['claude-test'])

    def test_time_without_log_entries_is_a_pause(self):
        Session(self).answers(0).answers(4).answers(60).answers(63)
        self.update()
        self.assertEqual(7, self.record('garden/s1')['active_minutes'])

    def test_signs_of_trouble_point_to_their_log_line(self):
        session = Session(self)
        session.says(0).runs(1, 'make', error=True)
        session.runs(3, 'rm', error=True, permissionDecision={'decision': 'reject'})
        session.runs(5, 'ls', error=True, result="The user doesn't want to proceed with this tool use.")
        session.says(7, '[Request interrupted by user]', origin=None)
        session.add(8, 'attachment', attachment={'type': 'queued_command', 'origin': {'kind': 'human'}, 'prompt': SECRET})
        session.says(9, origin={'kind': 'task-notification'}).says(9, origin=None, isCompactSummary=True)
        self.update()
        record = self.record('garden/s1')
        self.assertEqual({'failed': 1, 'refused': 2, 'stopped': 1, 'message': 2}, record['counts'])
        self.assertEqual([('message', 1), ('failed', 3), ('refused', 5), ('refused', 7), ('stopped', 8), ('message', 9)],
                         [(sign['kind'], sign['line']) for sign in record['signs']])
        self.assertEqual({str(session.path)}, {sign['log'] for sign in record['signs']})

    def test_commits_show_what_led_to_them(self):
        session = Session(self)
        session.runs(0, 'make', 20).runs(2, 'git -C . commit -m x', 30).runs(4, 'git commit -m y', 5, error=True)
        session.runs(6, 'git log --grep commit').runs(8, 'git add . && git commit -m z', 1)
        self.update()
        self.assertEqual([(50, 3), (16, 6)], [(commit['output_tokens'], commit['minutes'])
                                              for commit in self.record('garden/s1')['commits']])

    def test_only_commands_that_run_git_commit_are_commits(self):
        session = Session(self)
        for step, command in enumerate(("rg -F 'git commit' docs", 'echo "then git commit -m x"', 'rg commit | git commit-tree',
                                        "cat > a.sh <<'EOF'\ngit commit -m x\nEOF", 'echo git commit')):
            session.runs(2 * step, command, 1)
        session.runs(10, 'cd a && GIT_EDITOR=true git -C "b c" -c user.name=x commit --amend', 1)
        session.runs(12, "git add .\ngit commit -F - <<'EOF'\nIt's done\nEOF", 1)
        self.update()
        self.assertEqual([6, 1], [commit['output_tokens'] for commit in self.record('garden/s1')['commits']])

    def test_work_before_a_message_counts_towards_the_commit_after_it(self):
        session = Session(self)
        session.runs(0, 'make', 100).says(2).runs(3, 'git commit --amend --no-edit', 7)
        self.update()
        self.assertEqual([(107, 4)], [(commit['output_tokens'], commit['minutes'])
                                      for commit in self.record('garden/s1')['commits']])
        session.says(5).runs(6, 'make', 30).says(8).runs(9, 'git commit -m x', 1)
        self.update()
        self.assertEqual([107, 31], [commit['output_tokens'] for commit in self.record('garden/s1')['commits']])

    def test_helpers_count_in_the_session_that_started_them(self):
        Session(self).answers(0, 10).answers(4, 10)
        Session(self, helper='agent-1', folder='garden/shed').answers(2, 3).answers(6, 4)
        self.update()
        self.assertEqual(['garden/s1'], self.places())
        self.assertEqual((27, 6), (self.output('garden/s1'), self.record('garden/s1')['active_minutes']))

    def test_projects_keep_apart_and_worktrees_join_theirs(self):
        Session(self, 's1', 'code/garden').answers(0)
        Session(self, 's2', 'code/garden/.worktrees/pond').answers(0)
        Session(self, 's3', 'code/house').answers(0)
        self.update()
        self.assertEqual(['code-garden/s1', 'code-garden/s2', 'code-house/s3'], self.places())

    # Tickets

    def test_work_goes_to_the_ticket_that_a_command_or_file_names(self):
        session = Session(self)
        session.runs(0, 'cd .worktrees/ab-7 && make', 20).runs(2, 'make test', 1)
        session.answers(4, 300, uses=[{'type': 'tool_use', 'id': 'e', 'name': 'Edit', 'input': {
            'file_path': '/code/tools-ah-8/a.py', 'new_string': 'see feat/ab-9-x'}}])
        self.update()
        self.assertEqual(['AB/AB-7', 'AH/AH-8'], self.places())
        self.assertEqual((21, 300), (self.output('AB/AB-7'), self.output('AH/AH-8')))

    def test_a_look_at_another_ticket_changes_nothing(self):
        session = Session(self)
        session.runs(0, 'cd .worktrees/ab-7')
        for step, command in enumerate((
                'git -C .worktrees/ab-8 status', 'git log origin/feat/ab-8-x | head', 'rm -r w/ab-8 w/ab-9',
                "python3 - <<'EOF'\nopen('feat/ab-8-x')\nEOF", 'echo AB-8: done')):
            session.runs(2 + 2 * step, command)
        self.update()
        self.assertEqual(['AB/AB-7'], self.places())

    def test_the_title_of_a_commit_or_pull_request_decides(self):
        session = Session(self)
        session.runs(0, 'cd .worktrees/ab-7').runs(2, "git commit -F - <<'EOF'\nAB-8: Plant a tree\nEOF", 200)
        session.runs(4, 'cd .worktrees/ab-7').runs(6, 'gh pr create --head feat/ab-7-x --title "AB-9: Dig"', 300)
        session.runs(8, "~/.local/bin/gh pr create --title 'AB-10: Rake'", 400)
        self.update()
        self.assertEqual((20, 200, 300, 400), tuple(self.output(f'AB/AB-{number}') for number in (7, 8, 9, 10)))

    def test_work_after_a_message_waits_for_the_next_name(self):
        session = Session(self)
        session.runs(0, 'cd .worktrees/ab-7', 1)
        session.says(2).answers(3, 20).runs(4, 'cd .worktrees/ab-8', 20)
        session.says(6).answers(7, 300)
        self.update()
        self.assertEqual((1, 40, 300), (self.output('AB/AB-7'), self.output('AB/AB-8'), self.output('garden/s1')))
        session.runs(8, 'cd .worktrees/ab-9', 1)  # an update in between does not decide it
        self.update()
        self.assertEqual(['AB/AB-7', 'AB/AB-8', 'AB/AB-9'], self.places())
        self.assertEqual((301, 3), (self.output('AB/AB-9'), self.record('AB/AB-9')['active_minutes']))

    def test_a_message_without_an_answer_yet(self):
        session = Session(self)
        session.runs(0, 'cd .worktrees/ab-7').says(30)
        self.update()
        self.assertEqual(['AB/AB-7', 'garden/s1'], self.places())
        self.assertEqual(1, self.record('garden/s1')['counts']['message'])
        session.runs(31, 'cd .worktrees/ab-8')
        self.update()
        self.assertEqual(['AB/AB-7', 'AB/AB-8'], self.places())
        self.assertEqual(2, self.record('AB/AB-8')['active_minutes'])

    def test_a_session_that_goes_to_a_ticket_leaves_no_empty_record(self):
        Session(self).says(0).answers(1).runs(2, 'cd .worktrees/ab-7')
        self.update()
        self.assertEqual(['AB/AB-7'], self.places())
        self.assertEqual(3, self.record('AB/AB-7')['active_minutes'])

    def test_a_session_in_the_folder_of_a_ticket_belongs_to_it(self):
        Session(self, folder='garden/.worktrees/ab-7').says(0).answers(1, 20)
        self.update()
        self.assertEqual(['AB/AB-7'], self.places())

    def test_sessions_side_by_side_share_their_time(self):
        Session(self, 's1').runs(0, 'cd w/ab-7').answers(4)
        Session(self, 's2').runs(2, 'cd w/ab-7').answers(6)
        self.update()
        record = self.record('AB/AB-7')
        self.assertEqual((6, 2), (record['active_minutes'], len(record['sessions'])))

    # Codex

    def codex(self, name, source, *entries):
        meta = {'id': name, 'session_id': 'root', 'cwd': str(self.home / 'garden'), 'source': source,
                'creator_account_id': SECRET}
        path = self.home / '.codex/sessions/2027' / f'{name}.jsonl'
        path.parent.mkdir(parents=True, exist_ok=True)
        lines = [('session_meta', meta), ('turn_context', {'model': 'codex-test'}), *entries]
        path.write_text(''.join(json.dumps({'type': kind, 'timestamp': at(minute), 'payload': payload}) + '\n'
                                for minute, (kind, payload) in enumerate(lines)))

    @staticmethod
    def item(kind, **fields):
        return 'event_msg', {'type': 'item_completed', 'item': {'type': kind, 'status': 'completed', **fields}}

    def test_codex_commands_come_as_lists(self):
        self.codex('root', 'vscode', *[self.item('CommandExecution', command=command) for command in (
            ['rg', '-c', 'git commit'], ['echo', 'git commit'], ['git', '-c', 'user.name=A B', 'commit'],
            ['/bin/bash', '-lc', 'cd a && git commit -m x'])])
        self.update()
        self.assertEqual([5, 6], [commit['line'] for commit in self.record('garden/root')['commits']])

    def test_time_counts_without_tokens(self):
        self.codex('root', 'vscode', *[self.item('CommandExecution', command=['bash', '-lc', f'cd w/ab-{number}'])
                                       for number in (7, 8, 9)])
        self.update()
        self.assertEqual([1, 1], [self.record(f'AB/AB-{number}')['active_minutes'] for number in (8, 9)])

    def test_codex_sessions_are_recorded_too(self):
        item = self.item

        def tokens(**fields):
            return 'token_usage_record', {'usage': {'input_tokens': 9, 'cached_input_tokens': 4, 'output_tokens': 2}, **fields}

        self.codex('root', 'vscode', item('UserMessage', content=SECRET), tokens(model='codex-other'), tokens(),
                   item('CommandExecution', command=f'make {SECRET}', status='failed'),
                   item('CommandExecution', command=['bash', '-c', "cat <<'E' | git commit -F -\n/ab-9\nE"],
                        status='completed'),
                   item('FileChange', changes={'a.py': SECRET}, status='declined'),
                   ('event_msg', {'type': 'turn_aborted', 'reason': 'interrupted'}))
        self.codex('helper', {'subagent': {}}, item('UserMessage', content=SECRET), tokens())
        (self.home / '.codex/sessions/2027/other.jsonl').write_text('{"type": "something"}\n')
        self.update()
        record = self.record('garden/root')
        self.assertEqual({'codex-other': {'input': 9, 'cached_input': 4, 'output': 2},
                          'codex-test': {'input': 18, 'cached_input': 8, 'output': 4}}, record['tokens'])
        self.assertEqual({'failed': 1, 'refused': 1, 'stopped': 1, 'message': 1}, record['counts'])
        self.assertEqual((1, ['codex']), (len(record['commits']), record['agents']))

    # Pull requests, reviews and the task runner

    def test_pull_requests_join_their_ticket(self):
        self.pull('autonomous_battlefield', 1, 'feat/ab-7-tree', 'SUCCESS', 'FAILURE', 'PENDING', None, merged=at(8))
        self.pull('ordinalfrontier-infra', 2, 'tree', title='AB-7: Plant a tree')
        self.pull('ordinalfrontier-infra', 3, 'dev', title='AB-7, AB-8: Move to main')
        for name, verdict in (('r1', 'CHANGES_REQUESTED'), ('r2', 'AGREED')):
            folder = self.home / 'battlefield-reviews' / name
            folder.mkdir(parents=True)
            (folder / 'metadata.json').write_text(json.dumps({
                'pr_url': 'https://github.com/twhAuto/autonomous_battlefield/pull/1', 'reviewer': 'codex',
                'review_round': int(name[1]), 'usage': {'input_tokens': 3, 'output_tokens': 4}}))
            (folder / 'review.md').write_text(f'{SECRET}: AGREED would need a test. **{verdict}**')
        part = self.home / 'agent-hub/runs/one/page'
        part.mkdir(parents=True)
        (part / 'record.json').write_text(json.dumps({'ticket': 'AB-7', 'part': 'page', 'agent': 'claude',
                                                      'result': 'failed', 'reason': SECRET, 'seconds': 40}))
        self.assertIn('and are in no record: 1.', self.update())
        record = self.record('AB/AB-7')
        first, second = record['pull_requests']
        self.assertEqual({'passed': 1, 'failed': 1, 'failed_commits': ['c1']}, first['ci'])
        self.assertEqual(('merged', 'open'), (first['state'], second['state']))
        self.assertEqual(['CHANGES_REQUESTED', 'AGREED'], [review['verdict'] for review in first['reviews']])
        self.assertEqual(('page', 'failed'), tuple(record['runner_parts'][0][key] for key in ('part', 'result')))
        self.assertNotIn(SECRET, (self.records / 'AB/AB-7.json').read_text())
        shown = self.tool('show', 'ab-7')
        self.assertIn('CI 1 passed 1 failed', shown)
        self.assertIn('round 2: AGREED', shown)

    def test_records_survive_when_github_cannot_be_read(self):
        self.pull('wh-dev-tools', 1, 'feat/ah-7-tree')
        self.update()
        (self.home / 'gh-fails').touch()
        Session(self).answers(0)
        self.assertIn('GitHub could not be read', self.update())
        self.assertEqual(['AH/AH-7', 'garden/s1'], self.places())

    # Reading only what is new

    def test_a_later_update_reads_only_new_lines(self):
        session = Session(self)
        session.runs(0, 'cd w/ab-7', 5, error=True).answers(2, 5, 'm')
        session.add(2, 'padding', text='x' * 200000)
        self.assertIn('Read 0.2 MB', self.update())
        self.assertIn('Read 0.0 MB', self.update())
        session.answers(3, 8, 'm').runs(4, 'git commit -m x', 1)
        whole = session.path.read_text()
        session.path.write_text(whole[:-9])  # the last line is still being written
        self.update()
        self.assertEqual(0, len(self.record('AB/AB-7')['commits']))
        session.path.write_text(whole)
        self.update()
        in_steps = self.record('AB/AB-7')
        (self.records / 'state.json').unlink()
        self.update()
        self.assertEqual((in_steps, 14), (self.record('AB/AB-7'), self.output('AB/AB-7')))

    def test_a_log_can_be_replaced_or_deleted(self):
        session = Session(self)
        session.answers(0, 10).answers(1, 10)
        self.update()
        session.path.unlink()
        session.answers(0, 7)
        self.update()
        self.assertEqual(7, self.output('garden/s1'))
        session.path.unlink()
        self.update()
        self.assertEqual(7, self.output('garden/s1'))

    def test_lines_of_an_unknown_form_are_reported(self):
        Session(self).answers(0).add(1, 'assistant', message={'content': [{'type': 'tool_use'}]}).answers(2)
        self.assertIn('unknown form and were not counted: 1.', self.update())
        self.assertEqual(20, self.output('garden/s1'))

    def test_old_work_is_left_out(self):
        session = Session(self)
        session.answers(-60 * 24 * 40, 99).answers(0, 5)
        self.update()
        self.assertEqual(5, self.output('garden/s1'))

    # Privacy and limits

    def test_no_text_from_a_log_reaches_the_records(self):
        session = Session(self)
        session.says(0).runs(1, f'cd w/ab-7 && login {SECRET}', error=True).runs(3, f'git commit -m "{SECRET}"')
        session.add(5, 'user', message={'content': SECRET}, credential=SECRET, origin={'kind': 'human', 'from': SECRET})
        self.update()
        files = [path for path in self.records.rglob('*') if path.is_file()]
        self.assertIn(self.records / 'state.json', files)
        for path in files:
            self.assertNotIn(SECRET, path.read_text(), path)
        self.assertEqual(0o700, self.records.stat().st_mode & 0o777)

    def test_a_listed_folder_is_skipped(self):
        Session(self, 's1', 'garden').answers(0)
        Session(self, 's2', 'private/diary').answers(0)
        self.update()
        self.assertEqual(['garden/s1', 'private-diary/s2'], self.places())
        (self.home / 'agent-hub/skip.txt').write_text('# Not for the hub\n~/private\n')
        self.update()
        self.assertEqual(['garden/s1'], self.places())
        self.assertNotIn('diary', (self.records / 'state.json').read_text())

    def test_an_update_is_limited_and_runs_alone(self):
        self.update()
        limits = (self.home / 'limits').read_text()
        self.assertIn('--property=MemoryMax=1G', limits)
        self.assertIn('--property=CPUQuota=100%', limits)
        with (self.records / 'lock').open('w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.tool('update', fails='Another update is running')

    def test_show_and_summary(self):
        self.tool('summary', fails='no records yet')
        Session(self, 'abc1').says(0).answers(1, 20)
        Session(self, 'abc2').answers(0)
        self.update()
        self.assertIn('20 output', self.tool('show', 'abc1'))
        self.tool('show', 'abc', fails='2 records')
        Session(self, 's3').runs(0, 'cd .worktrees/ab-12')
        self.update()
        self.assertIn('AB-12', self.tool('show', 'AB-12'))
        self.tool('show', 'ab-1', fails='0 records')
        self.assertRegex(self.tool('summary'), r'garden +2 ')
        shutil.rmtree(self.home / '.claude')
        self.assertIn('3 records', self.update())


if __name__ == '__main__':
    unittest.main()
