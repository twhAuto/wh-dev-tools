#!/usr/bin/env python3
"""The list beside the chats shows each project with the sessions a person started. All logs are made up."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

TOOL = Path(__file__).resolve().parents[2] / 'scripts/hub/list-sessions.py'
HOUR = 60 * 60


class ListSessionsTest(unittest.TestCase):
    def setUp(self):
        # Not below /tmp, because sessions that ran there are left out.
        temporary = tempfile.TemporaryDirectory(dir=Path.home(), prefix='.test-list-sessions-')
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.now = time.time()

    def file(self, name, text='', hours=0):
        path = self.home / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        os.utime(path, (self.now - hours * HOUR,) * 2)
        return path

    def repository(self, name, hours=0):
        self.file(f'{name}/.git/HEAD', 'ref: refs/heads/main\n')
        self.file(f'{name}/.git/logs/HEAD', hours=hours)

    def claude(self, name, folder, hours, *entries):
        lines = [{'type': 'mode'}, {'type': 'user', 'cwd': str(self.home / folder)}, *entries]
        return self.file(f'.claude/projects/any/{name}.jsonl', ''.join(json.dumps(line) + '\n' for line in lines), hours)

    def codex(self, name, folder, hours, title=None, source='vscode'):
        meta = {'id': name, 'cwd': str(self.home / folder), 'source': source}
        self.file(f'.codex/sessions/2027/01/{name}.jsonl', json.dumps({'type': 'session_meta', 'payload': meta}) + '\n', hours)
        if title:
            with (self.home / '.codex/session_index.jsonl').open('a') as index:
                index.write(json.dumps({'id': name, 'thread_name': title}) + '\n')

    def list(self, **settings):
        ran = subprocess.run([sys.executable, str(TOOL)], capture_output=True, text=True, timeout=20,
                             env={'HOME': str(self.home), 'PATH': os.environ['PATH'], **settings})
        self.assertEqual((ran.returncode, ran.stderr), (0, ''))
        return json.loads(ran.stdout)['projects']

    def names(self, project):
        return [session['name'] for session in project['sessions']]

    def test_sessions_of_both_agents_are_listed_latest_first(self):
        self.repository('game', hours=90)
        log = self.claude('one', 'game', 3, {'type': 'ai-title', 'aiTitle': 'Old'}, {'type': 'ai-title', 'aiTitle': 'Login'})
        self.codex('two', 'game', 2, 'First')
        self.codex('two', 'game', 2, 'Draw')
        project, = self.list()
        self.assertEqual((project['name'], project['folder']), ('game', str(self.home / 'game')))
        self.assertEqual(self.names(project), ['Draw', 'Login'])
        session = project['sessions'][1]
        self.assertEqual({key: session[key] for key in ('agent', 'id', 'folder', 'log', 'in_use')},
                         {'agent': 'claude', 'id': 'one', 'folder': str(self.home / 'game'), 'log': str(log), 'in_use': False})
        self.assertAlmostEqual(project['last'], self.now - 2 * HOUR, delta=1)

    def test_claude_code_can_keep_its_logs_in_another_folder(self):
        (self.home / 'game').mkdir()
        self.claude('one', 'game', 1)
        (self.home / '.claude').rename(self.home / 'other')
        self.assertEqual(self.list(), [])
        self.assertEqual([project['name'] for project in self.list(CLAUDE_CONFIG_DIR=str(self.home / 'other'))], ['game'])

    def test_the_name_that_the_owner_gave_comes_first(self):
        self.claude('one', 'game', 1, {'type': 'custom-title', 'customTitle': 'Mine'}, {'type': 'ai-title', 'aiTitle': 'Login'})
        self.claude('two', 'game', 2, {'type': 'user', 'text': 'about "ai-title"'})
        (self.home / 'game').mkdir()
        self.assertEqual(self.names(self.list()[0]), ['Mine', None])

    def test_a_long_log_is_read_from_its_end(self):
        filler = [{'type': 'user', 'text': 'x' * 1000}] * 400
        self.claude('one', 'game', 1, {'type': 'ai-title', 'aiTitle': 'Old'}, *filler, {'type': 'ai-title', 'aiTitle': 'New'})
        (self.home / 'game').mkdir()
        self.assertEqual(self.names(self.list()[0]), ['New'])

    def test_a_session_that_just_wrote_is_in_use(self):
        (self.home / 'game').mkdir()
        self.claude('one', 'game', 0.05)
        self.claude('two', 'game', 0.1)
        self.assertEqual([session['in_use'] for session in self.list()[0]['sessions']], [True, False])

    def test_runs_that_no_person_started_are_left_out(self):
        (self.home / 'game').mkdir()
        self.claude('one', 'game', 1, {'type': 'ai-title', 'aiTitle': 'Login'})
        self.codex('review', 'game', 1)
        self.codex('helper', 'game', 1, 'Helper', source={'subagent': 'x'})
        self.file('.claude/projects/any/one/subagents/a.jsonl', json.dumps({'cwd': str(self.home / 'game')}) + '\n')
        self.file('.claude/projects/any/tmp.jsonl', json.dumps({'cwd': '/tmp/try'}) + '\n')
        self.file('.claude/projects/any/empty.jsonl')
        self.assertEqual([self.names(project) for project in self.list()], [['Login']])

    def test_old_sessions_and_skipped_folders_are_left_out(self):
        for folder in ('game', 'diary'):
            (self.home / folder).mkdir()
        self.claude('one', 'game', 29 * 24)
        self.claude('two', 'game', 31 * 24)
        self.claude('three', 'diary/2027', 1)
        self.file('agent-hub/skip.txt', f'# private\n{self.home}/diary\n')
        project, = self.list()
        self.assertEqual([session['id'] for session in project['sessions']], ['one'])

    def test_a_skipped_folder_inside_a_repository_is_left_out(self):
        self.repository('game')
        self.claude('one', 'game', 1)
        self.claude('two', 'game/diary', 1)
        self.file('agent-hub/skip.txt', f'{self.home}/game/diary\n')
        project, = self.list()
        self.assertEqual([session['id'] for session in project['sessions']], ['one'])

    def test_a_skipped_repository_does_not_come_back_through_its_surroundings(self):
        for name in ('all/diary', 'all/game'):
            self.repository(name)
        self.file('trees/diary-2/.git', f'gitdir: {self.home}/all/diary/.git/worktrees/diary-2\n')
        self.claude('around', 'all', 1)
        self.claude('worktree', 'trees/diary-2', 1)
        self.file('agent-hub/skip.txt', f'{self.home}/all/diary\n')
        projects = self.list()
        self.assertEqual({project['name'] for project in projects}, {'all', 'game'})
        self.assertEqual({session['id'] for project in projects for session in project['sessions']}, {'around'})

    def test_a_worktree_whose_repository_is_gone_is_a_project_of_its_own(self):
        self.file('game-12/.git', f'gitdir: {self.home}/moved/game/.git/worktrees/game-12\n')
        self.claude('one', 'game-12', 1)
        self.assertEqual([project['folder'] for project in self.list()], [str(self.home / 'game-12')])

    def test_a_worktree_belongs_to_its_repository_also_when_it_is_gone(self):
        self.repository('all/game', hours=90)
        self.file('all/game-12/.git', f'gitdir: {self.home}/all/game/.git/worktrees/game-12\n')
        self.claude('one', 'all/game-12/web', 1)
        self.claude('two', 'all/game/.worktrees/gone', 2)
        project, = self.list()
        self.assertEqual(project['folder'], str(self.home / 'all/game'))
        self.assertEqual([session['id'] for session in project['sessions']], ['one', 'two'])

    def test_a_folder_that_is_gone_counts_for_the_one_it_was_in(self):
        (self.home / 'notes').mkdir()
        self.claude('one', 'notes/old/draft', 1)
        self.assertEqual([project['folder'] for project in self.list()], [str(self.home / 'notes')])

    def test_repositories_inside_a_repository_are_no_projects(self):
        self.repository('game')
        self.repository('game/library')
        self.claude('one', 'game', 1)
        self.assertEqual([project['name'] for project in self.list()], ['game'])

    def test_repositories_in_the_folder_of_a_session_are_projects_too(self):
        self.repository('all/game', hours=5)
        self.repository('all/tools', hours=90)
        self.file('all/tools/.git/worktrees/tools-3/logs/HEAD', hours=3)
        self.file('all/tools-3/.git', f'gitdir: {self.home}/all/tools/.git/worktrees/tools-3\n')
        self.file('all/notes/readme.md')
        self.file('.git/config')  # an empty repository around everything, which is none
        self.claude('around', 'all', 4)
        self.claude('inside', 'all/game', 2)
        projects = self.list()
        self.assertEqual([project['name'] for project in projects], ['game', 'tools', 'all'])
        self.assertEqual([[session['id'] for session in project['sessions']] for project in projects],
                         [['inside'], [], ['around']])  # each session once

    def test_projects_with_the_same_name_can_be_told_apart(self):
        for folder in ('home/site', 'work/site', 'work/game'):
            self.repository(folder)
            self.claude(folder.replace('/', '-'), folder, 1)
        self.assertEqual({project['name'] for project in self.list()}, {'home/site', 'work/site', 'game'})

    def test_a_project_shows_eight_sessions(self):
        (self.home / 'game').mkdir()
        for number in range(10):
            self.claude(f'{number}', 'game', number + 1)
        self.assertEqual([session['id'] for session in self.list()[0]['sessions']], list('01234567'))

    def test_without_any_log_the_list_is_empty(self):
        self.assertEqual(self.list(), [])


if __name__ == '__main__':
    unittest.main()
