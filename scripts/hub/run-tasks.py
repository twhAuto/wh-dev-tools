#!/usr/bin/env python3
"""Run the parts of one task with the agents that suit them, and join the results on one branch.

`run` gives each part its own worktree, a short brief and a time limit, decides whether it kept
to its brief, and joins the parts. `check` runs the plan's check on the joined result: read the
change first, because the check runs its code with your own access. Nothing is committed, pushed
or merged. The plan format and all steps are in docs/developer/task-runner.md.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import datetime, timezone
import fcntl
from fnmatch import fnmatchcase
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
REVIEW = ROOT / '.agents/shared-skills/cross-review/scripts/cross-review.py'
HUB = Path.home() / 'agent-hub'
WORKERS = 2
EFFORT = 'medium'
WORKER_LIMITS = ('MemoryMax=2G', 'MemorySwapMax=0', 'CPUQuota=200%')
CHECK_LIMITS = ('MemoryMax=4G', 'MemorySwapMax=0', 'CPUQuota=400%')
NUMBER = (int, float)
PLAN_KEYS = {'ticket': str, 'branch': str, 'base': str, 'shared': str, 'parts': list, 'check': str,
             'check_minutes': NUMBER}
PART_KEYS = {'name': str, 'agent': str, 'goal': str, 'files': list, 'hand_back': list, 'minutes': NUMBER,
             'picture': dict}
PICTURE_KEYS = {'from': str, 'to': str, 'width': int, 'height': int, 'max_kb': NUMBER}
GIT_LOCK = threading.Lock()  # two worktrees cannot be added at the same moment


def load_review():
    """The cross-review script, which knows how to start both agents and read their token use."""
    if not REVIEW.is_file():
        raise ValueError('The shared skills are missing. Run: git submodule update --init .agents/shared-skills')
    spec = importlib.util.spec_from_file_location('cross_review', REVIEW)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def git(tree, *args):
    result = subprocess.run(['git', '-C', str(tree), *args], capture_output=True)
    if result.returncode:
        raise ValueError(f'git {args[0]} failed: {result.stderr.decode(errors="replace").strip()}')
    return result.stdout


def need(condition, message):
    if not condition:
        raise ValueError(f'Plan: {message}')


def check_keys(where, value, keys, optional=()):
    need(isinstance(value, dict), f'{where} must be an object')
    need(not set(value) - set(keys), f'{where} has unknown fields: {", ".join(sorted(set(value) - set(keys)))}')
    missing = set(keys) - set(value) - set(optional)
    need(not missing, f'{where} lacks: {", ".join(sorted(missing))}')
    wrong = sorted(key for key in value if not isinstance(value[key], keys[key]))
    need(not wrong, f'{where} has the wrong type of value for: {", ".join(wrong)}')


def read_plan(path):
    plan = json.loads(path.read_text(encoding='utf-8'))
    check_keys('the plan', plan, PLAN_KEYS, {'check_minutes'})
    need(re.fullmatch(r'[A-Z]+-\d+', plan['ticket']), 'ticket must look like AB-12')
    need(plan['ticket'].lower() in plan['branch'].lower(), 'the branch name must hold the ticket ID')
    need(plan['parts'], 'it has no parts')
    for part in plan['parts']:
        check_keys('a part', part, PART_KEYS, {'picture', 'files', 'hand_back'})
        name = part['name']
        need(re.fullmatch(r'[a-z0-9-]+', name), f'the name {name!r} may hold only a-z, 0-9 and -')
        need(part['agent'] in ('claude', 'codex'), f'{name}: agent must be claude or codex')
        need(0 < part['minutes'] <= 60, f'{name}: minutes must be from 1 to 60')
        if 'picture' in part:
            need(part['agent'] == 'codex', f'{name}: only codex can make a picture')
            need('files' not in part and 'hand_back' not in part, f'{name}: a picture part hands back only the picture')
            picture = part['picture']
            check_keys(f'{name}: picture', picture, PICTURE_KEYS)
            need(Path(picture['to']).suffix in ('.webp', '.jpg'), f'{name}: the picture must become .webp or .jpg')
            paths = [picture['from'], picture['to']]
        else:
            need(part.get('files') and part.get('hand_back'), f'{name}: files and hand_back are needed')
            paths = [*part['files'], *part['hand_back']]
        for file in paths:
            need(isinstance(file, str), f'{name}: files and hand_back hold paths')
            need(not Path(file).is_absolute() and '..' not in Path(file).parts,
                 f'{name}: {file} is outside the project')
    names = [part['name'] for part in plan['parts']]
    need(len(names) == len(set(names)), 'two parts have the same name')
    need(not {'joined', 'trees'} & set(names), 'the runner itself uses the names joined and trees')
    need(len(code_agents(plan)) < 2, 'one kind of agent must write all the code, so that the other can review it')
    if any('picture' in part for part in plan['parts']):
        need(importlib.util.find_spec('PIL'), 'pictures need Pillow (python3-pil)')
    return plan


def code_agents(plan):
    return {part['agent'] for part in plan['parts'] if 'picture' not in part}


def brief(plan, part):
    lines = ['You are one worker on a larger task. Do only your part.', '', f'Goal: {part["goal"]}', '',
             f'Details that every part shares and that you must not change: {plan["shared"]}', '']
    if 'picture' in part:
        picture = part['picture']
        lines += ['Make the picture with your built-in image generation tool, not with code.',
                  f'Save it as {picture["from"]}, and change no other file. It is cropped to '
                  f'{picture["width"]} x {picture["height"]} pixels afterwards, so use about that shape and keep '
                  'what matters away from the edges.']
    else:
        lines += ['Read AGENTS.md first and follow its rules for the files you change.',
                  'You may create or change only these files (* also matches folders):',
                  *[f'- {file}' for file in part['files']],
                  'You must hand back these files:', *[f'- {file}' for file in part['hand_back']]]
    lines += ['', 'Another worker may be making the other parts at the same time. You will not see them.',
              f'The lead takes care of the ticket ({plan["ticket"]}), the commit and the pull request.',
              'Do not use git, start other agents, or try another way when something is refused.',
              f'You have {part["minutes"]} minutes. If you cannot finish, say why.',
              'End with a short report: what you did, and what the person joining the parts must know.']
    return '\n'.join(lines) + '\n'


def user_systemd():
    return {'XDG_RUNTIME_DIR': os.environ.get('XDG_RUNTIME_DIR', f'/run/user/{os.getuid()}')}


def run_limited(review, argv, prompt, tree, limits, minutes, unit, logs):
    """Run a command in a systemd scope, so that it and everything it starts share one limit and end together."""
    seconds = minutes * 60
    scope = ['env', *[f'{key}={value}' for key, value in user_systemd().items()],
             'systemd-run', '--user', '--scope', '--quiet', f'--unit={unit}',
             *[f'--property={limit}' for limit in limits], f'--property=RuntimeMaxSec={int(seconds) + 30}',
             '--property=TimeoutStopSec=5', '--', 'env', '-u', 'XDG_RUNTIME_DIR', *argv]
    try:
        review.run_process(scope, prompt, tree, seconds, *logs)
    finally:
        # A process left behind could still change files after they are checked.
        stop_scopes(f'{unit}.scope')


def stop_scopes(pattern):
    result = subprocess.run(['systemctl', '--user', 'stop', pattern], env=os.environ | user_systemd(),
                            capture_output=True, text=True)
    if result.returncode not in (0, 5):  # 5: it has ended already
        raise RuntimeError(f'Could not stop {pattern}: {result.stderr.strip()}')


def claude_command(executable, model, effort, tools, output=('json',)):
    """Claude with these tools only, and with nothing from the user's own setup."""
    return [executable, '-p', '--model', model, '--effort', effort, '--restricted', '--tools', tools,
            '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '',
            '--settings', '{"disableAllHooks":true}', '--disable-slash-commands',
            '--no-session-persistence', '--output-format', *output]


def worker_command(agent, executable, model, tree, report, picture):
    """Claude gets file tools in its worktree and no shell. Codex gets a shell that sees only its worktree."""
    if agent == 'claude':
        # One message per line as it works, so that the user can watch. This format needs --verbose.
        return [*claude_command(executable, model, EFFORT, 'Read,Glob,Grep,Edit,Write', ('stream-json', '--verbose')),
                '--permission-mode', 'acceptEdits']
    installed = Path(executable).resolve()
    runtime = installed.parent.parent if installed.suffix == '.js' else installed.parent
    readable = {':minimal': 'read', ':workspace_roots': 'write', str(runtime): 'read'}
    if picture:
        # The image tool saves to generated_images and explains itself in a built-in skill.
        codex = Path(os.environ.get('CODEX_HOME', Path.home() / '.codex'))
        readable |= {str(codex / 'generated_images'): 'read', str(codex / 'skills/.system'): 'read'}
    files = '{' + ','.join(f'{json.dumps(path)}={json.dumps(access)}' for path, access in readable.items()) + '}'
    return [executable, 'exec', '--json', '--model', model, '-c', f'model_reasoning_effort="{EFFORT}"',
            '-c', 'default_permissions="worker"', '-c', f'permissions.worker.filesystem={files}',
            '-c', 'permissions.worker.network.enabled=false', '-c', 'allow_login_shell=false',
            '-c', 'approval_policy="never"', '--strict-config', '--ignore-user-config', '--ignore-rules',
            '--ephemeral', '--disable', 'hooks', '--disable', 'plugins', '--disable', 'apps',
            '--disable', 'multi_agent', '--disable', 'browser_use', '--disable', 'computer_use',
            '-C', str(tree), '--output-last-message', str(report), '-']


def fit_picture(tree, picture):
    """Crop and resize the picture, lower its quality until it is small enough, and return its first size."""
    from PIL import Image, ImageOps
    source, target = tree / picture['from'], tree / picture['to']
    for path in (source, target):
        # This script can write where the worker could not, so it must not follow the worker's links.
        if any(step.is_symlink() for step in (path, *path.parents) if step.is_relative_to(tree)):
            raise ValueError(f'The worker made a link in the path {path.relative_to(tree)}')
    if not source.is_file():
        raise ValueError(f'The worker did not hand back {picture["from"]}')
    try:
        with Image.open(source) as image:
            size = f'{image.width}x{image.height}'
            fitted = ImageOps.fit(image.convert('RGB'), (picture['width'], picture['height']),
                                  Image.Resampling.LANCZOS)
    except Image.DecompressionBombError as error:
        raise ValueError(f'{picture["from"]} is too large to open: {error}') from None
    source.unlink()
    target.unlink(missing_ok=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    for quality in range(90, 30, -10):
        fitted.save(target, quality=quality)
        if target.stat().st_size <= picture['max_kb'] * 1024:
            return size
    raise ValueError(f'The picture is larger than {picture["max_kb"]} KB even at low quality')


def changed_files(tree, commit, part):
    """Stage what the worker changed and return the paths. Raise when any of it is outside the brief."""
    git(tree, 'add', '--all')
    fields = git(tree, 'diff', '--cached', '--raw', '-z', '--no-renames', commit).decode().split('\0')
    modes, paths = fields[0:-1:2], fields[1::2]
    links = [path for mode, path in zip(modes, paths) if mode.split()[1] in ('120000', '160000')]
    picture = [part['picture']['to']] if 'picture' in part else None
    outside = [path for path in paths
               if not any(fnmatchcase(path, allowed) for allowed in picture or part['files'])]
    if outside or links:
        raise ValueError('The worker changed files outside its brief, or made links: ' + ', '.join([*outside, *links]))
    missing = [path for path in picture or part['hand_back'] if path not in paths]
    if missing:
        raise ValueError('The worker did not hand back: ' + ', '.join(missing))
    return paths


def claude_result(folder):
    """The line of Claude's log that holds its answer and token use, or None when it did not get that far."""
    for line in reversed((folder / 'stdout.log').read_text(encoding='utf-8', errors='replace').split('\n')):
        try:
            if json.loads(line)['type'] == 'result':
                return line
        except (ValueError, TypeError, KeyError):
            pass  # not a message, or cut off when the worker was stopped
    return None


def explain(error, minutes):
    text = str(error)
    if 'timed out' in text:
        return f'Out of time after {minutes} minutes'
    return text.replace('Reviewer exited', 'Exited').replace('private stderr.log', 'its stderr.log')


def run_part(review, repo, commit, plan, part, run, stop):
    folder, tree = run / part['name'], run / 'trees' / part['name']
    folder.mkdir()
    agent = part['agent']
    record = {'run': run.name, 'ticket': plan['ticket'], 'part': part['name'], 'agent': agent,
              'model': review.REVIEWERS[agent]['model'], 'reasoning_effort': EFFORT,
              'started_at': now(), 'result': 'not_started'}
    started = time.monotonic()
    try:
        with GIT_LOCK:
            if not stop.is_set():
                git(repo, 'worktree', 'add', '--quiet', '--detach', str(tree), commit)
        if stop.is_set():
            record['reason'] = 'The run stopped first'
            return record
        record['result'] = 'failed'
        print(f'{part["name"]}: {agent} started', flush=True)
        pointer = (tree / '.git').read_text(encoding='utf-8')
        text = brief(plan, part)
        (folder / 'brief.txt').write_text(text, encoding='utf-8')
        argv = worker_command(agent, shutil.which(agent), record['model'], tree, folder / 'report.md',
                              'picture' in part)
        try:
            run_limited(review, argv, text, tree, WORKER_LIMITS, part['minutes'],
                        f'agent-hub-{run.name}-{part["name"]}', (folder / 'stdout.log', folder / 'stderr.log'))
        finally:
            if agent == 'claude':
                result = claude_result(folder)
                record['usage'] = review.claude_usage(result) if result else None
            else:
                record['usage'] = review.reviewer_usage(agent, folder)
        if agent == 'claude':
            report = review.claude_report(result or '{}')
            (folder / 'report.md').write_text(report, encoding='utf-8')
        # Git runs commands that a changed pointer could name, so look before using git here again.
        if (tree / '.git').is_symlink() or (tree / '.git').read_text(encoding='utf-8') != pointer:
            raise ValueError("The worker changed the worktree's .git file")
        if 'picture' in part:
            record['picture_size'] = fit_picture(tree, part['picture'])
        record['changed'] = changed_files(tree, commit, part)
        (folder / 'part.patch').write_bytes(git(tree, 'diff', '--cached', '--binary', '--no-renames', commit))
        if (folder / 'stopped').exists():
            raise ValueError('Stopped')  # it may have ended as if it were done
        record['result'] = 'passed'
    except (OSError, RuntimeError, ValueError) as error:
        record['result'] = 'failed'
        stop.set()
        # The file is there when somebody asked to stop the worker. Its exit code does not tell.
        record['reason'] = 'Stopped' if (folder / 'stopped').exists() else explain(error, part['minutes'])
    finally:
        record['seconds'] = round(time.monotonic() - started)
        write_json(folder / 'record.json', record)
        print(f'{part["name"]}: {record["result"]} after {record["seconds"]}s. {record.get("reason", "")}', flush=True)
    return record


def join(repo, commit, plan, records, run):
    """Put all parts on the plan's branch, staged but not committed."""
    paths = [path for record in records for path in record['changed']]
    twice = sorted({path for path in paths if paths.count(path) > 1})
    if twice:
        raise ValueError('Two parts changed the same file: ' + ', '.join(twice))
    tree = run / 'trees/joined'
    git(repo, 'worktree', 'add', '--quiet', '--no-track', '-b', plan['branch'], str(tree), commit)
    for record in records:
        git(tree, 'apply', '--index', str(run / record['part'] / 'part.patch'))
    return tree


def check_run(review, run):
    """Run the plan's check on the joined result, and add the outcome to the run's record."""
    tree = run / 'trees/joined'
    plan, summary = (json.loads((run / name).read_text(encoding='utf-8')) for name in ('plan.json', 'run.json'))
    if summary['result'] != 'joined':  # a join that failed halfway leaves the folder behind
        raise ValueError(f'{run} has no joined result to check')
    minutes = plan.get('check_minutes', 10)
    outcome = {'started_at': now(), 'result': 'failed'}
    started = time.monotonic()
    try:
        run_limited(review, ['bash', '-c', plan['check']], '', tree, CHECK_LIMITS, minutes,
                    f'agent-hub-{run.name}-joined-check', (run / 'check.log', run / 'check-errors.log'))
        outcome['result'] = 'passed'
    except KeyboardInterrupt:
        outcome['reason'] = 'Stopped'
        raise ValueError('Stopped') from None
    except RuntimeError as error:
        outcome['reason'] = explain(error, minutes)
        raise ValueError(f'The check failed: {outcome["reason"]}. '
                         f'See {run}/check.log and check-errors.log') from None
    finally:
        outcome['seconds'] = round(time.monotonic() - started)
        summary['checks'].append(outcome)
        write_json(run / 'run.json', summary)
    author = ''.join(code_agents(plan)) or 'codex'
    print(f'The check passed after {outcome["seconds"]}s. Next: commit the change in {tree}, open a draft '
          f'pull request, and cross-review it with --author {author}.')


def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def write_json(path, value):
    """Write the file in one step, because the VS Code extension may be reading it."""
    temporary = path.with_suffix('.new')
    temporary.write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')
    temporary.replace(path)


def this_process():
    """This process for others to look up: its number, and its start, because numbers are used again."""
    return {'pid': os.getpid(), 'start': Path('/proc/self/stat').read_text().rsplit(') ', 1)[1].split()[19]}


def run_plan(review, repo, plan, source, run):
    commit = git(repo, 'rev-parse', '--verify', '--end-of-options', plan['base'] + '^{commit}').decode().strip()
    if subprocess.run(['git', '-C', str(repo), 'show-ref', '--quiet', f'refs/heads/{plan["branch"]}']).returncode == 0:
        raise ValueError(f'The branch {plan["branch"]} exists already')
    for agent in {part['agent'] for part in plan['parts']}:
        if not shutil.which(agent):
            raise ValueError(f'{agent} is not on PATH')
        if agent == 'codex':
            review.check_codex_version(shutil.which(agent))
    run.mkdir(mode=0o700, parents=True)  # it holds the agents' full output
    (run / 'trees').mkdir()
    (run / 'plan.json').write_bytes(source)
    summary = {'run': run.name, 'ticket': plan['ticket'], 'base': commit, 'branch': plan['branch'],
               # The chat that started it: of Claude Code, or of another agent in the Agent Hub app.
               'session': os.environ.get('CLAUDE_CODE_SESSION_ID') or os.environ.get('AGENT_HUB_SESSION'),
               'result': 'failed', 'checks': []}
    write_json(run / 'run.json', summary | {'result': 'running', 'process': this_process()})
    stop = threading.Event()
    try:
        with ThreadPoolExecutor(WORKERS) as pool:
            jobs = [pool.submit(run_part, review, repo, commit, plan, part, run, stop) for part in plan['parts']]
            try:
                records = [job.result() for job in jobs]
            except KeyboardInterrupt:
                stop.set()
                for part in plan['parts']:
                    if (run / part['name']).is_dir():
                        (run / part['name'] / 'stopped').touch()
                # A worker that was just starting has no scope to stop yet, so ask until all have ended.
                while wait(jobs, timeout=1).not_done:
                    stop_scopes(f'agent-hub-{run.name}-*.scope')
                raise
        if any(record['result'] != 'passed' for record in records):
            raise ValueError(f'Not every part passed, so nothing was joined. The worktrees are kept in {run}/trees')
        tree = join(repo, commit, plan, records, run)
        summary['result'] = 'joined'
    except KeyboardInterrupt:
        summary['reason'] = 'Stopped'
        raise ValueError('Stopped') from None
    except ValueError as error:
        summary['reason'] = str(error)
        raise
    finally:
        write_json(run / 'run.json', summary)
    for record in records:
        # Everything in them is in part.patch, and a worktree with a submodule needs --force.
        git(repo, 'worktree', 'remove', '--force', str(run / 'trees' / record['part']))
    print(f'Joined on branch {plan["branch"]} in {tree}, staged but not committed.\n'
          f'Next: read the whole change, then run:\n'
          + shlex.join(['python3', str(Path(__file__).resolve()), 'check', str(run)]))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    command = commands.add_parser('run', help='do the parts of a plan and join them')
    command.add_argument('plan', type=Path, help='the plan, a JSON file')
    command.add_argument('--repo', type=Path, default=Path.cwd(), help='the project to change (default: this folder)')
    command = commands.add_parser('check', help="run the plan's check on the joined result, after reading it")
    command.add_argument('folder', type=Path, help="the run's folder")
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    HUB.mkdir(mode=0o700, exist_ok=True)
    with (HUB / 'lock').open('w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if args.command == 'check':
                check_run(load_review(), args.folder.resolve())
            else:
                plan = read_plan(args.plan)
                run = HUB / 'runs' / f'{datetime.now():%Y%m%d-%H%M%S}-{plan["ticket"].lower()}'
                run_plan(load_review(), args.repo.resolve(), plan, args.plan.read_bytes(), run)
        except BlockingIOError:
            sys.exit('Another run is active. Only one runs at a time, so that at most two workers do.')
        except (OSError, RuntimeError, ValueError) as error:
            sys.exit(str(error))


if __name__ == '__main__':
    main()
