#!/usr/bin/env python3
"""The page shows what the records say, whatever text they hold. All logs here are made up."""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import unittest

HERE = Path(__file__).resolve().parent
PAGE = [sys.executable, str(HERE.parent / 'hub/hub-page.py')]
spec = importlib.util.spec_from_file_location('records', HERE / 'test-task-records.py')
made_up = importlib.util.module_from_spec(spec)
spec.loader.exec_module(made_up)
Session, at = made_up.Session, made_up.at
NOW = 2 * 24 * 60  # the made-up logs start two days ago
ATTACK = '<script>alert(1)</script>"\'><img src=x>'


class HubPageTest(unittest.TestCase):
    pull, tool = made_up.TaskRecordsTest.pull, made_up.TaskRecordsTest.tool

    def setUp(self):
        made_up.TaskRecordsTest.setUp(self)
        for name, text in (('wslpath', '#!/bin/sh\necho "W:$2"\n'), ('explorer.exe', '#!/bin/sh\necho "$1" > "$HOME/opened"\nexit 1\n')):
            (self.home / 'bin' / name).write_text(text)
            (self.home / 'bin' / name).chmod(0o755)

    def page(self, *arguments, fails=None):
        result = subprocess.run([*PAGE, *arguments], capture_output=True, text=True, timeout=60,
                                env={'PATH': f'{self.home}/bin:{os.environ["PATH"]}', 'HOME': str(self.home)})
        output = result.stdout + result.stderr
        self.assertEqual(bool(fails), bool(result.returncode), output)
        self.assertNotIn('Traceback', output)
        if fails:
            self.assertRegex(output, fails)
            return output
        return (self.home / 'agent-hub/index.html').read_text()

    def section(self, page, title):
        return page.split(f'<h2>{title}', 1)[1].split('<h2>', 1)[0]

    def note(self, **problems):
        folder = self.home / 'agent-hub/problems'
        folder.mkdir(parents=True)
        common = {'what': 'It wastes water.', 'rule': 'None', 'file': '/garden/AGENTS.md', 'change': 'Water once.', 'examples': [
            {'kind': 'message', 'work': f'AB-{day}', 'time': at(day), 'log': 'l', 'line': day, 'quote': f'again {day}'} for day in (1, 2)]}
        (folder / 'notes.json').write_text(json.dumps({'problems': {name: {**common, **fields} for name, fields in problems.items()}}))

    def test_shows_who_was_active_in_the_last_minutes(self):
        Session(self, 'busy').answers(NOW - 8).answers(NOW - 5, 2500)
        Session(self, 'busy', helper='agent-1').answers(NOW - 9).answers(NOW - 7)
        Session(self, 'idle').answers(NOW - 40)
        active = self.section(self.page(), 'Active in the last 10 minutes')
        self.assertIn('Session busy', active)
        self.assertIn('<dd>5 minutes ago</dd>', active)
        self.assertIn('<dd>4 min</dd>', active)  # from 9 to 5 minutes ago
        self.assertIn('<dd>2.5K</dd>', active)
        self.assertNotIn('Session idle', active)

    def test_names_only_the_agents_that_were_active(self):
        Session(self, folder='game/ab-7-tree').answers(0)
        path = self.home / '.codex/sessions/2027/rollout.jsonl'
        path.parent.mkdir(parents=True)
        path.write_text(''.join(json.dumps({'timestamp': at(NOW - 2), **entry}) + '\n' for entry in (
            {'type': 'session_meta', 'payload': {'id': 'c1', 'cwd': str(self.home / 'game/ab-7-tree')}},
            {'type': 'turn_context', 'payload': {'model': 'codex-test'}},
            {'type': 'token_usage_record', 'payload': {'usage': {'input_tokens': 9, 'cached_input_tokens': 0, 'output_tokens': 2}}})))
        page = self.page()
        self.assertIn('AB tickets, codex</p>', self.section(page, 'Active'))
        self.assertIn('claude, codex</td>', self.section(page, 'Work'))

    def test_says_when_nobody_was_active(self):
        Session(self).answers(0)
        self.assertIn('No agent was active.', self.section(self.page(), 'Active'))

    def test_projects_match_the_summary(self):
        for name, folder, output in (('s1', 'garden', 1500), ('s2', 'garden', 500), ('s3', 'kitchen', 40)):
            session = Session(self, name, folder)
            session.says(0).answers(4, output, cache_read_input_tokens=999).runs(8, 'make', error=True).runs(10, 'git commit -m x')
        projects = self.section(self.page(), 'Projects')
        rows = [re.sub(r'<[^>]+>', ' ', row).split() for row in re.findall(r'<tr>(<td.*?)</tr>', projects)]
        self.assertEqual([['garden', '0.4', '2.0K', '2', '2.0K', '100%', '2', '0', '2'],
                          ['kitchen', '0.2', '60', '1', '1.0K', '100%', '1', '0', '1']], rows)
        summary = [line.split() for line in self.tool('summary').splitlines()[1:3]]
        self.assertEqual([[row[0], row[1], row[6], row[8]] for row in rows], [[line[0], line[2], line[6], line[13]] for line in summary])

    def test_shows_pull_requests_with_reviews_and_ci(self):
        Session(self, folder='game/ab-7-tree').answers(0)
        self.pull('autonomous_battlefield', 5, 'feat/ab-7-tree', 'SUCCESS', 'FAILURE', title='AB-7: Plant a tree', merged=at(5))
        review = self.home / 'battlefield-reviews/one'
        review.mkdir(parents=True)
        (review / 'metadata.json').write_text(json.dumps({
            'pr_url': 'https://github.com/twhAuto/autonomous_battlefield/pull/5', 'reviewer': 'codex', 'review_round': 1}))
        (review / 'review.md').write_text('CHANGES_REQUESTED')
        work = self.section(self.page(), 'Work')
        self.assertIn('<b>AB-7</b> Plant a tree', work)
        self.assertIn('href="https://github.com/twhAuto/autonomous_battlefield/pull/5"', work)
        self.assertIn('(merged). CI passed 1, failed 1. Reviews: codex round 1: changes requested.', work)

    def test_shows_a_ticket_without_a_session(self):
        Session(self).answers(0)
        self.pull('autonomous_battlefield', 5, 'feat/ab-7-tree', title='AB-7: Plant a tree', merged=at(NOW - 1))
        page = self.page()
        self.assertIn('<b>AB-7</b> Plant a tree', self.section(page, 'Work'))
        self.assertNotIn('AB-7', self.section(page, 'Active'))
        self.assertIn('Sessions are recorded since ', self.section(page, 'Projects'))

    def test_gives_no_date_without_sessions(self):
        self.pull('autonomous_battlefield', 5, 'feat/ab-7-tree', title='AB-7: Plant a tree')
        self.assertNotIn('Sessions are recorded since ', self.page())

    def test_shows_problems_with_their_status(self):
        Session(self).answers(0)
        self.note(P1={'title': 'Old', 'status': 'fixed'}, P2={'title': 'Open', 'status': 'reported'}, P3={'title': 'Hidden', 'status': 'declined'},
                  P4={'title': 'Rare', 'status': 'seen'}, P5={'title': 'Agreed', 'status': 'accepted'})
        problems = self.section(self.page(), 'Problems')
        self.assertEqual(['P2: Open', 'P5: Agreed', 'P1: Old'], re.findall(r'<b>(P\d: \w+)</b>', problems))
        for text in ('Waiting for your decision', 'Accepted, not done yet', 'Fixed', 'Seen 2 times in 2 pieces of work', 'again 1',
                     'Water once.', 'Noted and not reported yet: 1.'):
            self.assertIn(text, problems)
        for text in ('Hidden', 'Rare'):
            self.assertNotIn(text, problems)

    def test_text_from_logs_cannot_become_code(self):
        Session(self, folder='game/ab-7-tree').answers(NOW - 1)
        Session(self, 's2', folder=f'{ATTACK}').answers(NOW - 1)
        self.pull('autonomous_battlefield', 5, 'feat/ab-7-tree', title=f'AB-7: {ATTACK}')
        self.note(P1={'title': ATTACK, 'what': ATTACK, 'rule': ATTACK, 'file': ATTACK, 'change': ATTACK, 'status': 'reported', 'examples': [
            {'kind': 'message', 'work': ATTACK, 'time': at(1), 'log': 'l', 'line': 1, 'quote': ATTACK}]})
        page = self.page()
        self.assertEqual(1, page.count('<script'))
        self.assertNotIn('<img', page)
        self.assertNotIn('"\'>', page)
        nonce, = re.findall(r"script-src 'nonce-([^']+)'", page)
        self.assertIn(f'<script nonce="{nonce}">', page)
        self.assertIn("default-src 'none'", page)
        self.assertNotIn(nonce, self.page())

    def test_only_the_user_can_read_the_page(self):
        Session(self).answers(0)
        self.page()
        self.page()
        self.assertEqual(0o600, (self.home / 'agent-hub/index.html').stat().st_mode & 0o777)

    def test_opens_the_page_in_the_browser_of_windows(self):
        Session(self).answers(0)
        self.page('--no-open')
        self.assertFalse((self.home / 'opened').exists())
        self.page()
        self.assertEqual(f'W:{self.home}/agent-hub/index.html\n', (self.home / 'opened').read_text())

    def test_does_not_show_old_records_as_new(self):
        Session(self).answers(0)
        self.page()
        (self.home / 'agent-hub/index.html').unlink()
        with (self.records / 'lock').open('w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.page(fails='Another update is running\nThe records could not be updated')
        self.assertFalse((self.home / 'agent-hub/index.html').exists())

    def test_says_when_there_is_nothing_to_show(self):
        self.page(fails='There are no records to show')


if __name__ == '__main__':
    unittest.main()
