#!/usr/bin/env python3
"""The task runner joins only parts that kept to their brief. Stand-ins replace both agents and systemd."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
RUNNER = [sys.executable, str(ROOT / 'scripts/hub/run-tasks.py')]
STAND_INS = {
    # Notes the limits and its process number, and runs the command.
    'systemd-run': """#!/bin/sh
while [ "$1" != -- ]; do
  case "$1" in --unit=*) unit="${1#--unit=}" ;; --property=*) echo "$1" >> "$HOME/limits" ;; esac
  shift
done
shift
echo $$ > "$HOME/$unit.scope"
exec "$@"
""",
    'systemctl': """#!/bin/sh
cd "$HOME"
for scope in $3; do
  kill $(cat "$scope") 2> /dev/null
  echo "$scope" >> stopped
done
""",
    'codex': """#!/bin/sh
[ "$1" = --version ] && echo "codex-cli 0.178.0" && exit
exec python3 "$HOME/agent.py" codex "$@"
""",
    'claude': '#!/bin/sh\nexec python3 "$HOME/agent.py" claude "$@"\n',
}
# Each worker runs the code that the test wrote for its part, in its worktree.
AGENT = '''
import json, os, pathlib, sys, time
home, agent, args, brief = pathlib.Path.home(), sys.argv[1], sys.argv[2:], sys.stdin.read()
name = pathlib.Path.cwd().name
(home / f'args-{name}').write_text(json.dumps(args))
def write(path, text='x'):
    pathlib.Path(path).parent.mkdir(parents=True, exist_ok=True)
    pathlib.Path(path).write_text(text)
begin = time.time()
if agent == 'claude':
    print(json.dumps({'type': 'assistant', 'message': {'content': [{'type': 'text', 'text': 'I start.'}]}}), flush=True)
exec((home / f'do-{name}.py').read_text())
(home / f'time-{name}').write_text(json.dumps([begin, time.time()]))
if agent == 'claude':
    print(json.dumps({'type': 'result', 'subtype': 'success', 'result': 'All\u2028done',
                      'usage': {'input_tokens': 5, 'output_tokens': 7}}, ensure_ascii=False))
else:
    pathlib.Path(args[args.index('--output-last-message') + 1]).write_text('Done')
    print(json.dumps({'type': 'turn.completed', 'usage': {'input_tokens': 3, 'output_tokens': 4}}))
'''
DRAW = "from PIL import Image; Image.new('RGB', (1254, 1254), 'navy').save('raw.png')"


class RunTasksTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        (self.home / 'bin').mkdir()
        for name, text in STAND_INS.items():
            (self.home / 'bin' / name).write_text(text)
            (self.home / 'bin' / name).chmod(0o755)
        (self.home / 'agent.py').write_text(AGENT)
        (self.home / '.gitconfig').write_text('[user]\nname = Test\nemail = test@example.invalid\n'
                                              '[init]\ndefaultBranch = main\n')
        self.env = {'PATH': f'{self.home}/bin:{os.environ["PATH"]}', 'HOME': str(self.home), 'GIT_CONFIG_NOSYSTEM': '1'}
        self.repo = self.home / 'project'
        self.repo.mkdir()
        self.git('init', '--quiet')
        (self.repo / 'page.css').write_text('plain\n')
        self.git('add', '--all')
        self.git('commit', '--quiet', '--message', 'start')

    def git(self, *args, tree=None):
        return subprocess.check_output(['git', '-C', str(tree or self.repo), *args], env=self.env, text=True).strip()

    def code(self, name='page', does="write('page.css', 'picture')", **fields):
        (self.home / f'do-{name}.py').write_text(does)
        return {'name': name, 'agent': 'claude', 'goal': 'Show the picture.', 'files': ['page.css'],
                'hand_back': ['page.css'], 'minutes': 1, **fields}

    def picture(self, does=DRAW, **fields):
        (self.home / 'do-picture.py').write_text(does)
        picture = {'from': 'raw.png', 'to': 'art/sky.webp', 'width': 160, 'height': 90, 'max_kb': 20}
        return {'name': 'picture', 'agent': 'codex', 'goal': 'Draw the sky.', 'minutes': 1, 'picture': picture,
                **fields}

    def command(self, *parts, **fields):
        plan = {'ticket': 'AB-12', 'branch': 'feat/ab-12-sky', 'base': 'main', 'shared': 'The picture is art/sky.webp.',
                'check': 'test -f art/sky.webp && grep -q picture page.css', 'parts': list(parts), **fields}
        (self.home / 'plan.json').write_text(json.dumps(plan))
        return [*RUNNER, 'run', str(self.home / 'plan.json'), '--repo', str(self.repo)]

    def start(self, *parts, fails=None, **fields):
        return self.finish(self.command(*parts, **fields), fails)

    def check(self, fails=None):
        return self.finish([*RUNNER, 'check', str(self.run_folder())], fails)

    def finish(self, command, fails):
        result = subprocess.run(command, env=self.env, capture_output=True, text=True, timeout=60)
        output = result.stdout + result.stderr
        self.assertEqual(bool(fails), bool(result.returncode), output)
        if fails:
            self.assertRegex(output, fails)
            self.assertNotIn('Traceback', output)
        return output

    def run_folder(self):
        runs = list((self.home / 'agent-hub/runs').glob('*'))
        self.assertEqual(1, len(runs))
        return runs[0]

    def record(self, name):
        return json.loads((self.run_folder() / name / 'record.json').read_text())

    def summary(self):
        return json.loads((self.run_folder() / 'run.json').read_text())

    def stop(self, command, started):
        """Stop a command once the file that shows its progress is there, and return its output."""
        with subprocess.Popen(command, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True) as process:
            deadline = time.monotonic() + 20
            while not started.exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            began = time.monotonic()
            process.terminate()
            output = process.communicate(timeout=40)[0]
        self.assertEqual((1, True), (process.returncode, 'Stopped' in output), output)
        self.assertLess(time.monotonic() - began, 10)
        self.assertNotIn('Traceback', output)

    def branches(self):
        return self.git('branch', '--format', '%(refname:short)').split()

    def test_both_parts_are_joined_on_the_branch_and_recorded(self):
        self.start(self.picture(), self.code())
        joined = self.run_folder() / 'trees/joined'
        self.assertEqual('feat/ab-12-sky', self.git('branch', '--show-current', tree=joined))
        self.assertEqual(['art/sky.webp', 'page.css'],
                         self.git('diff', '--cached', '--name-only', 'main', tree=joined).split())
        with Image.open(joined / 'art/sky.webp') as image:
            self.assertEqual(('WEBP', (160, 90)), (image.format, image.size))
        self.assertEqual(['joined'], [tree.name for tree in joined.parent.iterdir()])
        self.assertEqual('', self.git('status', '--porcelain'))
        picture, page = self.record('picture'), self.record('page')
        self.assertEqual(('codex', 'passed', 3, '1254x1254'),
                         (picture['agent'], picture['result'], picture['usage']['input_tokens'],
                          picture['picture_size']))
        self.assertEqual(('claude', 'passed', 7, ['page.css']),
                         (page['agent'], page['result'], page['usage']['output_tokens'], page['changed']))
        self.assertEqual('All\u2028done', (self.run_folder() / 'page/report.md').read_text())
        self.assertEqual(('joined', []), (self.summary()['result'], self.summary()['checks']))
        self.assertEqual(json.loads((self.home / 'plan.json').read_text()),
                         json.loads((self.run_folder() / 'plan.json').read_text()))
        self.assertIn('--property=MemoryMax=2G', (self.home / 'limits').read_text())
        scopes = [f'agent-hub-{self.run_folder().name}-{name}.scope' for name in ('page', 'picture')]
        self.assertEqual(scopes, sorted((self.home / 'stopped').read_text().split()))

    def test_others_can_see_what_is_going_on(self):
        look = '''write('page.css', 'picture')
run = pathlib.Path('../..')
(home / 'run.json').write_text((run / 'run.json').read_text())
(home / 'log').write_text((run / 'page/stdout.log').read_text())
pid = json.loads((home / 'run.json').read_text())['process']['pid']
(home / 'started').write_text(pathlib.Path(f'/proc/{pid}/stat').read_text())'''
        for name in ('CLAUDE_CODE_SESSION_ID', 'AGENT_HUB_SESSION'):  # by Claude Code, and by Agent Hub for the others
            with self.subTest(name):
                self.setUp()
                self.env[name] = 'the chat'
                self.start(self.code(does=look))
                during = json.loads((self.home / 'run.json').read_text())
                self.assertEqual('running', during['result'])
                started = (self.home / 'started').read_text().rsplit(') ', 1)[1].split()[19]
                self.assertEqual(during['process']['start'], started)
                self.assertIn('I start.', (self.home / 'log').read_text())  # while the worker is still at work
                self.assertNotIn('process', self.summary())
                self.assertEqual(['the chat'] * 2, [during['session'], self.summary()['session']])  # who started it

    def test_stopped_worker_is_recorded_as_stopped(self):
        half = "write('page.css', 'picture'); write('../../page/stopped'); "
        for end, used in {'sys.exit(1)': None, "print('{\"type\"', flush=True); os._exit(143)": None, 'pass': 7}.items():
            with self.subTest(end):
                self.setUp()
                self.start(self.code(does=half + end), fails='page: failed after .*Stopped')
                usage = self.record('page')['usage']
                self.assertEqual(('Stopped', used), (self.record('page')['reason'], usage and usage['output_tokens']))

    def test_workers_cannot_start_other_agents(self):
        self.start(self.picture(), self.code())
        claude, codex = (json.loads((self.home / f'args-{name}').read_text()) for name in ('page', 'picture'))
        self.assertEqual('Read,Glob,Grep,Edit,Write', claude[claude.index('--tools') + 1])
        self.assertEqual('stream-json', claude[claude.index('--output-format') + 1])  # so that the user can watch
        self.assertIn(['--disable', 'multi_agent'], [codex[i:i + 2] for i in range(len(codex))])
        self.assertIn('permissions.worker.network.enabled=false', codex)
        self.assertIn('generated_images', ' '.join(codex))

    def test_only_a_picture_part_can_read_generated_pictures(self):
        self.start(self.code(agent='codex'))
        self.assertNotIn('generated_images', (self.home / 'args-page').read_text())

    def test_picture_links_cannot_reach_files_outside_the_worktree(self):
        mine = "; (home / 'mine').mkdir(); (home / 'mine/sky.webp').write_text('mine')"
        cases = {'art/sky.webp': "; os.mkdir('art'); os.symlink(home / 'mine/sky.webp', 'art/sky.webp')",
                 'art': "; os.symlink(home / 'mine', 'art')"}
        for link, does in cases.items():
            with self.subTest(link):
                self.setUp()
                self.start(self.picture(DRAW + mine + does), fails='made a link in the path art/sky.webp')
                self.assertEqual('mine', (self.home / 'mine/sky.webp').read_text())

    def test_run_folder_is_private_even_when_the_hub_folder_is_not(self):
        (self.home / 'agent-hub/runs').mkdir(parents=True, mode=0o755)
        self.start(self.code())
        self.assertEqual(0o700, self.run_folder().stat().st_mode & 0o777)

    def test_part_that_breaks_its_brief_fails_and_nothing_is_joined(self):
        cases = {'outside its brief.*other.css': "write('page.css', 'picture'); write('other.css')",
                 'did not hand back: page.css': 'pass',
                 'or made links: page.css': "os.remove('page.css'); os.symlink('/etc/hostname', 'page.css')",
                 "changed the worktree's .git file": "write('page.css', 'picture'); write('.git', 'gitdir: /tmp')",
                 'Exited 3': 'sys.exit(3)'}
        for reason, does in cases.items():
            with self.subTest(reason):
                self.setUp()  # a fresh project for each case
                self.start(self.code(does=does), fails=reason)
                self.assertEqual(['main'], self.branches())
                self.assertEqual('failed', self.record('page')['result'])

    def test_part_that_runs_out_of_time_fails(self):
        self.start(self.code(does='time.sleep(30)', minutes=0.01), fails='Out of time')
        self.assertLess(self.record('page')['seconds'], 10)

    def test_at_most_two_workers_run_at_once(self):
        names = ['a', 'b', 'c', 'd']
        parts = [self.code(name, f"write('{name}'); time.sleep(0.4)", files=[name], hand_back=[name]) for name in names]
        self.start(*parts, check='true')
        times = [json.loads((self.home / f'time-{name}').read_text()) for name in names]
        self.assertEqual(2, max(sum(begin <= moment < end for begin, end in times) for moment, _ in times))

    def test_failed_part_keeps_waiting_parts_from_starting(self):
        slow = self.code('slow', "write('slow'); time.sleep(1)", files=['slow'], hand_back=['slow'])
        later = self.code('later', "write('later')", files=['later'], hand_back=['later'])
        self.start(self.code(does='pass'), slow, later, fails='Not every part passed')
        self.assertEqual(['failed', 'passed', 'not_started'],
                         [self.record(name)['result'] for name in ('page', 'slow', 'later')])

    def test_check_runs_only_when_asked_and_again_after_a_fix(self):
        self.start(self.code(), check='touch "$HOME/checked"; echo looking >&2; grep -q fixed page.css')
        self.assertFalse((self.home / 'checked').exists())
        self.check(fails='The check failed: Exited 1')
        self.assertIn('looking', (self.run_folder() / 'check-errors.log').read_text())
        (self.run_folder() / 'trees/joined/page.css').write_text('fixed')
        self.assertIn('--author claude', self.check())
        self.assertEqual(['failed', 'passed'], [check['result'] for check in self.summary()['checks']])

    def test_run_that_was_not_joined_cannot_be_checked(self):
        self.start(self.code(does='pass'), fails='Not every part passed')
        self.check(fails='no joined result')

    def test_half_joined_run_cannot_be_checked(self):
        # A file and a folder of the same name pass as different paths, and the second patch does not apply.
        self.start(self.code('one', "write('art')", files=['art'], hand_back=['art']),
                   self.code('two', "write('art/sky')", files=['art/*'], hand_back=['art/sky']),
                   check='true', fails='git apply failed')
        self.assertTrue((self.run_folder() / 'trees/joined/art').is_file())
        self.check(fails='no joined result')

    def test_printed_check_command_works(self):
        output = self.start(self.code(), check='true')
        self.assertIn('The check passed', self.finish(['sh', '-c', output.splitlines()[-1]], None))

    def test_two_parts_cannot_change_the_same_file(self):
        self.start(self.code('one', "write('page.css', '1')"), self.code('two', "write('page.css', '2')"),
                   fails='same file: page.css')

    def test_bad_plan_starts_nothing(self):
        cases = {'unknown fields: checks': dict(checks='true'), 'must look like AB-12': dict(ticket='12'),
                 'must hold the ticket ID': dict(branch='feat/sky'), 'wrong type of value for: base': dict(base=1)}
        for reason, fields in cases.items():
            with self.subTest(reason):
                self.start(self.code(), fails=reason, **fields)
        parts = {'one kind of agent': [self.code(), self.code('two', agent='codex')],
                 'only codex can make': [self.picture(agent='claude')], 'same name': [self.code(), self.code()],
                 'runner itself uses': [self.code('trees')],
                 'outside the project': [self.code(files=['../x'])], 'minutes must be': [self.code(minutes=90)]}
        for reason, part in parts.items():
            with self.subTest(reason):
                self.start(*part, fails=reason)
        self.assertFalse((self.home / 'agent-hub/runs').exists())

    def test_stopping_a_run_stops_its_workers(self):
        ends = 'import signal; signal.signal(signal.SIGTERM, lambda *_: os._exit(1)); write(home / "ready"); time.sleep(30)'
        self.stop(self.command(self.code(does=ends)), self.home / 'ready')
        self.assertEqual(('Stopped', 'Stopped'), (self.summary()['reason'], self.record('page')['reason']))

    def test_stopping_a_run_during_checkout_starts_no_worker(self):
        hook = self.repo / '.git/hooks/post-checkout'
        hook.write_text('#!/bin/sh\ntouch "$HOME/checkout"\nsleep 1\n')
        hook.chmod(0o755)
        self.stop(self.command(self.code()), self.home / 'checkout')
        self.assertEqual('not_started', self.record('page')['result'])
        self.assertFalse((self.home / 'args-page').exists())

    def test_stopping_a_check_is_recorded(self):
        self.start(self.code(), check='touch "$HOME/checking"; sleep 30')
        self.stop([*RUNNER, 'check', str(self.run_folder())], self.home / 'checking')
        self.assertEqual('Stopped', self.summary()['checks'][0]['reason'])

    def test_only_one_run_at_a_time(self):
        (self.home / 'agent-hub').mkdir()
        with (self.home / 'agent-hub/lock').open('w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.start(self.code(), fails='Another run is active')


if __name__ == '__main__':
    unittest.main()
