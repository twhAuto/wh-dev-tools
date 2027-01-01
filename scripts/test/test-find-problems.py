#!/usr/bin/env python3
"""Only problems with real examples that keep coming back are reported. All logs here are made up."""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
TOOL = [sys.executable, str(ROOT / 'scripts/hub/find-problems.py')]
NOON = datetime.now().astimezone().replace(hour=12, minute=0, second=0, microsecond=0) - timedelta(days=10)
STAND_INS = {
    # Notes the limits and runs the command.
    'systemd-run': """#!/bin/sh
while [ "$1" != -- ]; do echo "$1" >> "$HOME/limits"; shift; done
shift
exec "$@"
""",
    'systemctl': '#!/bin/sh\necho "$@" >> "$HOME/stopped"\n',
    # Has no pull requests, or the ones that the test wrote.
    'gh': """#!/bin/sh
[ -e "$HOME/gh-fails" ] && echo "not signed in" >&2 && exit 1
for word; do case "$word" in name=*) file="$HOME/pulls-${word#name=}.json" ;; esac; done
[ -e "$HOME/gh-is-slow" ] && [ -z "${file##*wh-dev-tools*}" ] && sleep 3
[ -e "$file" ] && exec cat "$file"
echo '{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}'
""",
    # Keeps its prompt and options, and gives the next answer that the test wrote.
    'claude': """#!/usr/bin/env python3
import json, os, sys, time
from pathlib import Path
home = Path.home()
number = len(list(home.glob('prompt-*'))) + 1
(home / f'prompt-{number}').write_text(sys.stdin.read())
(home / f'options-{number}').write_text(json.dumps(sys.argv[1:]))
if (home / 'claude-waits').exists():
    time.sleep(30)
answer = home / f'answer-{number}'
if not answer.exists():
    sys.exit('no answer')
print(json.dumps({'subtype': 'success', 'result': answer.read_text(),
                  'usage': {'input_tokens': 700, 'output_tokens': 30}}))
""",
}


def at(day, minute=0):
    return (NOON + timedelta(days=day, minutes=minute)).astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')


class FindProblemsTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        (self.home / 'bin').mkdir()
        for name, text in STAND_INS.items():
            (self.home / 'bin' / name).write_text(text)
            (self.home / 'bin' / name).chmod(0o755)
        self.environment = {'PATH': f'{self.home}/bin:{os.environ["PATH"]}', 'HOME': str(self.home)}
        self.hub = self.home / 'agent-hub/problems'
        self.hub.mkdir(parents=True)
        self.rule('garden/AGENTS.md', 'Water the plants in the morning.')
        self.allow('garden')
        self.calls = self.answers = 0

    def allow(self, *folders):
        (self.hub / 'projects.txt').write_text('# May be read\n' + ''.join(f'{self.home / folder}\n' for folder in folders))

    def notes_folder(self, folder):
        """Where Claude Code keeps its private notes for a folder. The names of two folders can give the same one."""
        name = ''.join(letter if letter.isalnum() else '-' for letter in str(self.home / folder))
        return self.home / '.claude/projects' / name / 'memory'

    def rule(self, place, text):
        path = self.home / place
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return str(path)

    def log(self, session, folder, entry):
        path = self.notes_folder(folder).parent / f'{session}.jsonl'
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('a') as file:
            file.write(json.dumps({'cwd': str(self.home / folder), **entry}) + '\n')

    def says(self, day, text, session='s1', folder='garden', minute=0):
        self.log(session, folder, {'type': 'user', 'timestamp': at(day, minute), 'origin': {'kind': 'human'},
                                   'message': {'content': text}})

    def answers_owner(self, day, text, session='s1', folder='garden', minute=0, uses=()):
        self.calls += 1
        self.log(session, folder, {'type': 'assistant', 'timestamp': at(day, minute), 'message': {
            'id': f'm{self.calls}', 'model': 'claude-test', 'content': [{'type': 'text', 'text': text}, *uses],
            'usage': {'input_tokens': 1, 'output_tokens': 1}}})

    def fails(self, day, command, result, session='s1', folder='garden', minute=0, **fields):
        use = {'type': 'tool_use', 'id': f't{self.calls}', 'name': 'Bash', 'input': {'command': command}}
        self.answers_owner(day, '', session, folder, minute, [use])
        self.log(session, folder, {'type': 'user', 'timestamp': at(day, minute), **fields, 'message': {'content': [
            {'type': 'tool_result', 'tool_use_id': use['id'], 'is_error': True, 'content': result}]}})

    def problem(self, *examples, known='', **fields):
        return {'known': known, 'title': 'Plants are watered twice', 'what': 'It wastes water.', 'rule': 'None',
                'file': str(self.home / 'garden/AGENTS.md'), 'change': 'Water once.', 'harm': 2,
                'examples': [{'id': name, 'quote': quote} for name, quote in examples], **fields}

    def will_answer(self, *problems):
        self.answers += 1
        (self.home / f'answer-{self.answers}').write_text(json.dumps({'problems': problems}))

    def tool(self, *arguments, fails=None):
        result = subprocess.run([*TOOL, *arguments], capture_output=True, text=True, timeout=60, env=self.environment)
        output = result.stdout + result.stderr
        self.assertEqual(bool(fails), bool(result.returncode), output)
        self.assertNotIn('Traceback', output)
        if fails:
            self.assertRegex(output, fails)
        return output

    def prompt(self, number=1):
        return (self.home / f'prompt-{number}').read_text()

    def prompts(self):
        return len(list(self.home.glob('prompt-*')))

    def notes(self):
        return json.loads((self.hub / 'notes.json').read_text())

    def three_messages(self):
        for day in range(3):
            self.says(day, f'please water once only, day {day}')
        self.will_answer(self.problem(*((f'E{number}', 'please water once only') for number in (1, 2, 3))))

    def test_reports_what_came_back_on_three_days(self):
        self.three_messages()
        output = self.tool('run')
        self.assertIn('## P1: Plants are watered twice', output)
        self.assertIn('Seen 3 times, in 1 piece of work, on 3 days. For example', output)
        self.assertIn('> Water once.', output)
        self.assertIn('please water once only', output)
        report, = self.hub.glob('runs/*/report.md')
        self.assertIn('## P1', report.read_text())
        self.assertEqual('reported', self.notes()['problems']['P1']['status'])

    def test_reports_what_came_back_in_three_sessions_on_one_day(self):
        for number in range(3):
            self.says(1, 'please water once only', session=f'session{number}', minute=number)
        self.will_answer(self.problem(*((f'E{number}', 'please water once only') for number in (1, 2, 3))))
        self.assertIn('in 3 pieces of work, on 1 day.', self.tool('run'))

    def test_three_times_in_one_session_on_one_day_is_not_enough(self):
        for number in range(3):
            self.says(1, 'please water once only', minute=number)
        self.will_answer(self.problem(*((f'E{number}', 'please water once only') for number in (1, 2, 3))))
        self.assertIn('No new problem came back often enough', self.tool('run'))

    def test_keeps_a_rare_problem_until_it_has_come_back_often_enough(self):
        self.says(0, 'please water once only')
        self.says(1, 'please water once only')
        self.will_answer(self.problem(('E1', 'please water once'), ('E2', 'please water once')))
        self.assertNotIn('## P1', self.tool('run'))
        notes = self.notes()
        notes['since'] = datetime.fromisoformat(at(2)).timestamp()
        (self.hub / 'notes.json').write_text(json.dumps(notes))
        self.says(5, 'again, please water once only')
        self.will_answer(self.problem(('E1', 'again, please water once'), known='P1'))
        self.assertIn('Seen 3 times, in 1 piece of work, on 3 days', self.tool('run'))
        self.assertIn('[P1] seen: Plants are watered twice', self.prompt(2))

    def test_drops_examples_that_do_not_exist(self):
        for day in range(3):
            self.says(day, 'please water once only')
        self.will_answer(self.problem(('E1', 'please water once'), ('E2', 'never said this at all'), ('E9', 'please water once')),
                         self.problem(('E7', 'please water once'), title='Made up'))
        output = self.tool('run')
        self.assertIn('No new problem came back often enough', output)
        self.assertIn('not found: 3', output)
        self.assertEqual(['P1'], list(self.notes()['problems']))
        self.assertEqual(1, len(self.notes()['problems']['P1']['examples']))

    def test_counts_one_log_line_once(self):
        self.says(0, 'please water once only and early')
        self.will_answer(self.problem(('E1', 'please water once'), ('E1', 'once only and early')),)
        self.tool('run')
        self.assertEqual(1, len(self.notes()['problems']['P1']['examples']))

    def test_reads_only_what_is_new(self):
        self.three_messages()
        self.tool('run')
        output = self.tool('run')
        self.assertEqual(1, self.prompts())
        self.assertIn('Messages from the owner: 0.', output)
        self.assertIn('## Waiting for your decision\n\n- P1: Plants are watered twice', output)

    def test_reads_only_the_projects_on_the_list(self):
        self.says(0, 'a secret of the diary', session='s2', folder='diary')
        self.says(0, 'please water once only')
        self.rule('diary/AGENTS.md', 'Keep the diary closed.')
        self.will_answer()
        self.tool('run')
        self.assertIn('please water once only', self.prompt())
        self.assertNotIn('diary', self.prompt())

    def test_needs_a_list_of_projects(self):
        self.allow('gone')
        self.tool('run', fails='folders that do not exist: .*gone')
        (self.hub / 'projects.txt').unlink()
        self.tool('run', fails='Write the project folders that may be read in .*projects.txt')
        self.assertEqual(0, self.prompts())

    def test_claude_has_no_tools_and_the_run_has_limits(self):
        self.three_messages()
        self.tool('run')
        options = json.loads((self.home / 'options-1').read_text())
        self.assertEqual('', options[options.index('--tools') + 1])
        self.assertIn('--restricted', options)
        self.assertIn('--no-session-persistence', options)
        limits = (self.home / 'limits').read_text()
        for limit in ('MemoryMax=1G', 'MemorySwapMax=0', 'CPUQuota=100%', 'RuntimeMaxSec=7200'):
            self.assertIn(f'--property={limit}', limits)
        self.assertEqual(1, limits.count('MemoryMax'))  # the update of the records shares them

    def test_gives_the_words_before_a_message_without_what_the_editor_added(self):
        self.answers_owner(0, 'I watered them twice.')
        self.says(0, '<ide_opened_file>private.txt</ide_opened_file>please water once only', minute=1)
        self.will_answer()
        self.tool('run')
        self.assertIn('The agent had said: I watered them twice.\nplease water once only', self.prompt())
        self.assertNotIn('private.txt', self.prompt())

    def test_groups_the_same_failure_and_leaves_out_what_failed_once(self):
        for number in range(3):
            self.fails(number, f'dig {number}', f'Exit code {number}\nshovel: /home/{number}/hole{number} is too deep', session=f's{number}')
        self.fails(1, 'sing', 'no voice', minute=5)
        self.will_answer(self.problem(('E1', 'is too deep')))
        output = self.tool('run')
        self.assertIn('failed command, ', self.prompt())
        self.assertIn('in garden s0, garden s1, garden s2, 3 times in all\nCommand: Bash: dig 0', self.prompt())
        self.assertNotIn('no voice', self.prompt())
        self.assertIn('Seen 3 times, in 3 pieces of work', output)

    def test_gives_refused_commands_and_stops(self):
        self.fails(0, 'rm -r garden', 'not allowed here', permissionDecision={'decision': 'reject'})
        self.answers_owner(0, 'I will dig now.', minute=1)
        self.log('s1', 'garden', {'type': 'user', 'timestamp': at(0, 2), 'message': {
            'content': [{'type': 'text', 'text': '[Request interrupted by user]'}]}})
        self.will_answer()
        self.tool('run')
        self.assertRegex(self.prompt(), r'refused command, .*\nCommand: Bash: rm -r garden\nnot allowed here')
        self.assertRegex(self.prompt(), r'the owner stopped the agent, .*\nThe agent had said: I will dig now.')

    def test_reads_codex_sessions(self):
        path = self.home / '.codex/sessions/2026/rollout.jsonl'
        path.parent.mkdir(parents=True)
        items = [{'type': 'AgentMessage', 'content': [{'type': 'Text', 'text': 'Watered twice.'}]},
                 {'type': 'UserMessage', 'content': [{'type': 'text', 'text': 'please water once only'}]},
                 *({'type': 'CommandExecution', 'command': ['/bin/bash', '-lc', 'dig'], 'status': 'failed',
                    'aggregated_output': 'the ground is frozen'} for _ in range(2))]
        entries = [{'type': 'session_meta', 'payload': {'id': 'c1', 'cwd': str(self.home / 'garden')}},
                   *({'type': 'event_msg', 'payload': {'type': 'item_completed', 'item': item}} for item in items)]
        path.write_text(''.join(json.dumps({'timestamp': at(0, minute), **entry}) + '\n' for minute, entry in enumerate(entries)))
        self.will_answer()
        self.tool('run')
        self.assertIn('The agent had said: Watered twice.\nplease water once only', self.prompt())
        self.assertIn('Command: dig\nthe ground is frozen', self.prompt())

    def test_gives_reviews_and_failed_ci_of_tickets_once(self):
        self.says(0, 'start', folder='garden/ab-12-sky')
        node = {'number': 5, 'title': 'A title', 'headRefName': 'feat/ab-12-sky', 'state': 'OPEN', 'createdAt': at(0),
                'mergedAt': None, 'updatedAt': datetime.now(timezone.utc).isoformat(), 'additions': 5, 'deletions': 2, 'changedFiles': 3, 'commits': {
                    'nodes': [{'commit': {'oid': 'c1', 'statusCheckRollup': {'state': 'FAILURE'}}}]}}
        (self.home / 'pulls-autonomous_battlefield.json').write_text(json.dumps({'data': {'repository': {'pullRequests': {
            'pageInfo': {'hasNextPage': False}, 'nodes': [node]}}}}))
        review = self.home / 'battlefield-reviews/one'
        review.mkdir(parents=True)
        (review / 'metadata.json').write_text(json.dumps({'pr_url': 'https://github.com/twhAuto/autonomous_battlefield/pull/5'}))
        (review / 'review.md').write_text('The sky is green.\nCHANGES_REQUESTED')
        moment = datetime.fromisoformat(at(1)).timestamp()
        os.utime(review / 'review.md', (moment, moment))
        self.will_answer()
        self.tool('run')
        self.assertRegex(self.prompt(), r'code review, .*AB-12\nThe sky is green\.')
        self.assertIn('CI failed on 1 commit of pull request twhAuto/autonomous_battlefield#5, which was opened on ', self.prompt())
        self.tool('run')
        self.assertEqual(1, self.prompts())

    def failing(self, *results):
        node = {'number': 5, 'title': 'A title', 'headRefName': 'feat/ab-12-sky', 'state': 'OPEN', 'createdAt': at(0), 'mergedAt': None,
                'updatedAt': datetime.now(timezone.utc).isoformat(), 'additions': 5, 'deletions': 2, 'changedFiles': 3, 'commits': {
                    'nodes': [{'commit': {'oid': name, 'statusCheckRollup': {'state': state}}} for name, state in results]}}
        (self.home / 'pulls-autonomous_battlefield.json').write_text(json.dumps({'data': {'repository': {'pullRequests': {
            'pageInfo': {'hasNextPage': False}, 'nodes': [node]}}}}))

    def test_gives_another_failed_commit_after_the_first_one_passed(self):
        self.says(0, 'start', folder='garden/ab-12-sky')
        self.failing(('c1', 'FAILURE'))
        self.will_answer()
        self.tool('run')
        self.failing(('c1', 'SUCCESS'), ('c2', 'FAILURE'))
        self.will_answer()
        self.tool('run')
        self.assertEqual(2, self.prompts())
        self.assertIn('CI failed on 1 commit of', self.prompt(2))

    def test_waits_for_github_because_reviews_would_be_lost(self):
        self.three_messages()
        (self.home / 'gh-fails').touch()
        self.tool('run', fails='GitHub could not be read')
        self.assertEqual(0, self.prompts())
        (self.home / 'gh-fails').unlink()
        self.assertIn('## P1', self.tool('run'))

    def test_leaves_what_arrives_during_the_update_for_the_next_run(self):
        self.says(0, 'please water once only')
        (self.home / 'gh-is-slow').touch()
        self.will_answer()
        started = time.time()
        self.tool('run')
        self.assertLess(self.notes()['since'], started + 2 - 60)

    def test_does_not_follow_a_link_out_of_the_projects(self):
        (self.home / 'garden/CLAUDE.md').symlink_to(self.rule('diary/CLAUDE.md', 'The diary is secret.'))
        self.rule('garden/shared/dig/SKILL.md', 'Dig deep.')
        (self.home / 'garden/.agents/skills').mkdir(parents=True)
        (self.home / 'garden/.agents/skills/dig').symlink_to('../../shared/dig')
        self.says(0, 'please water once only')
        self.will_answer()
        self.tool('run')
        self.assertIn('Dig deep.', self.prompt())
        self.assertNotIn('The diary is secret.', self.prompt())

    def test_only_the_user_can_read_the_notes(self):
        self.hub.chmod(0o755)
        self.three_messages()
        self.tool('run')
        self.assertEqual(0o700, self.hub.stat().st_mode & 0o777)

    def test_a_quote_counts_only_where_it_was_said(self):
        for number in range(3):
            self.fails(number, f'dig {number}', 'the hole is too deep', session=f's{number}')
        self.will_answer(self.problem(('E1', 'Bash: dig 0')))
        self.assertNotIn('## P1', self.tool('run'))
        self.assertEqual(['garden s0'], [example['work'] for example in self.notes()['problems']['P1']['examples']])

    def test_finds_a_failure_that_comes_back_in_different_readings(self):
        for day in range(3):
            self.fails(day, 'dig', 'the hole is too deep', minute=0)
            for number in range(270):
                self.says(day, f'{number} ' + 'x' * 1500, minute=1 + number)
        self.will_answer(self.problem(('E1', 'the hole is too deep')))
        self.will_answer(self.problem(('E1', 'nothing like it')), self.problem(('E1', 'the hole is too deep'), known='P1'))
        for _ in range(4):
            self.will_answer()
        self.tool('run')
        self.assertGreater(self.prompts(), 2)
        self.assertEqual(3, sum(self.prompt(number + 1).count('the hole is too deep') for number in range(self.prompts())))

    def test_remembers_failures_when_a_later_reading_stops(self):
        for day in range(2):
            self.fails(day, 'dig', 'the hole is too deep')
            for number in range(270):
                self.says(day, f'{number} ' + 'x' * 1500, minute=1 + number)
        self.will_answer()
        self.tool('run', fails='Claude did not finish')
        self.assertIn('the hole is too deep', self.prompt(1))
        self.answers = self.prompts()
        for _ in range(2):
            self.will_answer()
        self.tool('run')
        self.assertIn('the hole is too deep', self.prompt(3))
        self.assertEqual({}, self.notes()['failures'])

    def test_reads_commands_and_refused_changes_of_codex(self):
        path = self.home / '.codex/sessions/2026/rollout.jsonl'
        path.parent.mkdir(parents=True)
        items = [{'type': 'CommandExecution', 'command': ['rm', '-r', 'pond'], 'status': 'declined'},
                 {'type': 'FileChange', 'changes': {'/garden/fence.txt': {}}, 'status': 'declined'}]
        entries = [{'type': 'session_meta', 'payload': {'id': 'c1', 'cwd': str(self.home / 'garden')}},
                   *({'type': 'event_msg', 'payload': {'type': 'item_completed', 'item': item}} for item in items)]
        path.write_text(''.join(json.dumps({'timestamp': at(0, minute), **entry}) + '\n' for minute, entry in enumerate(entries)))
        self.will_answer()
        self.tool('run')
        self.assertIn('Command: rm -r pond', self.prompt())
        self.assertIn('/garden/fence.txt', self.prompt())

    def test_reads_on_after_an_incomplete_tool_call(self):
        self.answers_owner(0, 'I dig.', uses=[{'type': 'tool_use'}])
        self.fails(0, 'dig', 'not allowed', minute=1, permissionDecision={'decision': 'reject'})
        self.says(0, 'please water once only', minute=2)
        self.will_answer()
        self.tool('run')
        self.assertIn('please water once only', self.prompt())

    def test_failed_ci_alone_is_not_a_problem(self):
        nodes = []
        for number in (1, 2, 3):
            self.says(0, 'start', session=f's{number}', folder=f'garden/ab-{number}-sky', minute=number)
            nodes.append({'number': number, 'title': 'A title', 'headRefName': f'feat/ab-{number}-sky', 'state': 'OPEN',
                          'createdAt': at(0), 'mergedAt': None, 'updatedAt': datetime.now(timezone.utc).isoformat(), 'additions': 5, 'deletions': 2,
                          'changedFiles': 3, 'commits': {'nodes': [
                              {'commit': {'oid': 'c1', 'statusCheckRollup': {'state': 'FAILURE'}}}]}})
        (self.home / 'pulls-autonomous_battlefield.json').write_text(json.dumps({'data': {'repository': {'pullRequests': {
            'pageInfo': {'hasNextPage': False}, 'nodes': nodes}}}}))
        self.will_answer(self.problem(*((f'E{number}', 'CI failed on 1 commit') for number in (4, 5, 6))))
        self.assertIn('No new problem came back often enough', self.tool('run'))
        self.assertEqual(3, len(self.notes()['problems']['P1']['examples']))

    def test_gives_rules_once_with_the_private_notes_but_no_change_to_them(self):
        rule = 'Water the plants in the morning.'
        self.rule('garden/.agents/skills/dig/SKILL.md', f'{rule}\n\nDig deep.')
        self.rule('garden/worktree/.git', 'gitdir: elsewhere')
        self.rule('garden/worktree/AGENTS.md', 'An old rule.')
        (self.home / 'garden/private').mkdir()
        for folder, text in (('garden', 'The owner likes roses.'), ('garden-private', 'The neighbour hides a key.'),
                             ('garden/pond/deep', 'The pond has fish.')):
            self.rule(self.notes_folder(folder) / 'MEMORY.md', text)
        self.says(0, 'please water once only')
        self.says(0, 'feed the fish', session='s2', folder='garden/pond/deep')
        self.says(0, 'open the door', session='s3', folder='garden-private')
        self.will_answer()
        self.tool('run')
        self.assertEqual(1, self.prompt().count(rule))
        for text in ('Dig deep.', 'The owner likes roses.', 'The pond has fish.'):
            self.assertIn(text, self.prompt())
        for text in ('An old rule.', 'The neighbour hides a key.', 'open the door'):
            self.assertNotIn(text, self.prompt())
        options = json.loads((self.home / 'options-1').read_text())
        form = json.loads(options[options.index('--json-schema') + 1])
        files = form['properties']['problems']['items']['properties']['file']['enum']
        self.assertEqual([str((self.home / 'garden' / place).resolve()) for place in ('AGENTS.md', '.agents/skills/dig/SKILL.md')]
                         + ['a new skill'], files)

    def test_leaves_out_private_notes_that_a_neighbour_shares(self):
        self.rule(self.notes_folder('garden/private') / 'MEMORY.md', 'The neighbour hides a key.')
        self.says(0, 'please water once only', folder='garden/private')
        self.says(0, 'open the door', session='s2', folder='garden-private')
        (self.home / 'agent-hub/skip.txt').write_text(f'{self.home}/garden-private\n')  # so that no record tells of it
        self.will_answer()
        self.tool('run')
        self.assertIn('please water once only', self.prompt())
        self.assertNotIn('The neighbour hides a key.', self.prompt())

    def test_reports_at_most_three_and_keeps_the_rest_for_the_next_report(self):
        for day in range(3):
            self.says(day, 'please water once only')
        quotes = [(f'E{number}', 'please water once') for number in (1, 2, 3)]
        self.will_answer(*(self.problem(*quotes, title=f'Problem {number}', harm=harm) for number, harm in enumerate((1, 3, 2, 3))))
        output = self.tool('run')
        for name in ('P2: Problem 1', 'P3: Problem 2', 'P4: Problem 3'):
            self.assertIn(f'## {name}', output)
        self.assertNotIn('Problem 0', output)
        self.assertIn('Kept for the next report: 1.', output)
        output = self.tool('run')
        self.assertIn('## P1: Problem 0', output)
        self.assertNotIn('## P2', output)

    def test_a_declined_problem_does_not_come_back(self):
        self.three_messages()
        self.tool('run')
        self.assertIn('P1 is declined', self.tool('decide', 'p1', 'decline', '--note', 'I like it'))
        self.says(5, 'please water once only')
        notes = self.notes()
        notes['since'] = datetime.fromisoformat(at(4)).timestamp()
        (self.hub / 'notes.json').write_text(json.dumps(notes))
        self.will_answer(self.problem(('E1', 'please water once'), known='P1'))
        output = self.tool('run')
        self.assertNotIn('P1', output.split('The report is in')[0])
        self.assertEqual(3, len(self.notes()['problems']['P1']['examples']))
        self.assertIn('[P1] declined: Plants are watered twice', self.prompt(2))
        self.assertIn('The owner said: I like it', self.prompt(2))
        options = json.loads((self.home / 'options-2').read_text())
        self.assertNotIn('P1', options[options.index('--json-schema') + 1])

    def test_says_whether_a_fix_helped(self):
        self.three_messages()
        self.tool('run')
        self.assertIn('## Accepted, and not done yet', self.tool('decide', 'P1', 'accept') + self.tool('run'))
        self.tool('decide', 'P1', 'fixed')
        self.assertIn('- P1: Plants are watered twice: not seen since', self.tool('run'))
        notes = self.notes()
        notes['since'] = notes['problems']['P1']['decided'] = datetime.fromisoformat(at(4)).timestamp()
        (self.hub / 'notes.json').write_text(json.dumps(notes))
        self.says(5, 'please water once only')
        self.will_answer(self.problem(('E1', 'please water once'), known='P1'))
        self.assertIn('seen 1 more time since, so the change did not help enough', self.tool('run'))

    def test_only_a_reported_problem_can_be_decided(self):
        self.says(0, 'please water once only')
        self.will_answer(self.problem(('E1', 'please water once')))
        self.tool('run')
        self.tool('decide', 'P1', 'accept', fails='No report has a problem P1')
        self.tool('decide', 'P7', 'accept', fails='No report has a problem P7')

    def test_goes_on_after_a_reading_that_failed(self):
        for number in range(700):  # more than fits in one reading
            self.says(0 if number < 350 else 1, f'{number} please water once only ' + 'x' * 1500, minute=number % 350)
        self.will_answer(self.problem(('E1', 'please water once only')))
        self.tool('run', fails='Claude did not finish: Exited 1')
        first = self.notes()
        self.assertEqual(['P1'], list(first['problems']))
        self.assertEqual(2, self.prompts())
        self.answers = 2
        while self.answers < 5:
            self.will_answer()
        self.tool('run')
        self.assertIn('\n0 please water', self.prompt(1))
        self.assertNotIn('\n0 please water', self.prompt(3))
        self.assertEqual(self.prompt(2).split('# The new evidence')[1], self.prompt(3).split('# The new evidence')[1])

    def test_stopping_it_stops_claude(self):
        self.says(0, 'please water once only')
        (self.home / 'claude-waits').touch()
        process = subprocess.Popen([*TOOL, 'run'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=self.environment)
        while not self.prompts() and process.poll() is None:
            pass
        process.terminate()
        _, errors = process.communicate(timeout=20)
        self.assertEqual(1, process.returncode, errors)
        self.assertIn('Stopped.', errors)
        self.assertRegex((self.home / 'stopped').read_text(), rf'stop agent-hub-find-problems-{process.pid}\.scope')
        subprocess.run(['pkill', '-f', f'{self.home}/bin/claude'])


if __name__ == '__main__':
    unittest.main()
