#!/usr/bin/env python3
"""Copies of the shared files stay equal to one version, and the files fit every repository."""
import importlib.util
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('shared_files', ROOT / 'scripts/dev/shared-files.py')
shared = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shared)


def rules(text):
    return f'{shared.BEGIN}\n{text}\n{shared.END}\n'


class CopyTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.source, self.copy = Path(temporary.name, 'source'), Path(temporary.name, 'copy')
        self.git('init', '--quiet', '--initial-branch', 'main')
        self.first = self.publish({'AGENTS.md': '# Tools\n' + rules('Be kind.'), 'tools/a.sh': 'one\n', 'old.md': 'old\n'})
        self.copy.mkdir()
        (self.copy / 'AGENTS.md').write_text('# Game\n' + rules('') + 'Its own rules.\n')

    def git(self, *args):
        self.source.mkdir(exist_ok=True)
        return subprocess.check_output(['git', '-C', str(self.source), '-c', 'user.name=Test',
                                        '-c', 'user.email=test@example.invalid', *args], text=True).strip()

    def publish(self, files):
        for path, content in files.items():
            (self.source / path).parent.mkdir(exist_ok=True)
            (self.source / path).write_text(content)
        link = self.source / 'link'
        if not link.is_symlink():
            link.symlink_to('tools')
        (self.source / shared.LIST).write_text('# A comment.\n' + '\n'.join([*files, 'link']) + '\n')
        self.git('add', '--all')
        self.git('commit', '--quiet', '--message', 'Publish')
        return self.git('rev-parse', 'HEAD')

    def update(self, ref='origin/main'):
        return shared.update(self.copy, ref, str(self.source))

    def test_update_copies_one_version_and_keeps_the_repositorys_own_rules(self):
        self.assertEqual(self.first, self.update())
        self.assertEqual('# Game\n' + rules('Be kind.') + 'Its own rules.\n', (self.copy / 'AGENTS.md').read_text())
        self.assertEqual('one\n', (self.copy / 'link/a.sh').read_text())
        self.assertTrue((self.copy / 'link').is_symlink())
        lock, changed = shared.check(self.copy)
        self.assertEqual((self.first, []), (lock['commit'], changed))

    def test_check_reports_every_edited_or_missing_copy(self):
        self.update()
        (self.copy / 'AGENTS.md').write_text('# Game\n' + rules('Be quick.'))
        (self.copy / 'tools/a.sh').write_text('two\n')
        (self.copy / 'old.md').unlink()
        self.assertEqual(['AGENTS.md', 'tools/a.sh', 'old.md'], shared.check(self.copy)[1])

    def test_check_ignores_the_repositorys_own_rules(self):
        self.update()
        with (self.copy / 'AGENTS.md').open('a') as file:
            file.write('Another rule.\n')
        self.assertEqual([], shared.check(self.copy)[1])

    def test_a_later_version_removes_dropped_files_and_an_earlier_one_can_be_chosen(self):
        self.update()
        second = self.publish({'AGENTS.md': rules('Be brief.'), 'tools/a.sh': 'two\n'})
        self.assertEqual(second, self.update())
        self.assertFalse((self.copy / 'old.md').exists())
        self.assertEqual('two\n', (self.copy / 'tools/a.sh').read_text())
        self.assertEqual(self.first, self.update(self.first))
        self.assertEqual('one\n', (self.copy / 'tools/a.sh').read_text())

    def test_update_does_not_overwrite_an_edited_copy(self):
        self.update()
        self.publish({'AGENTS.md': rules('Be brief.'), 'tools/a.sh': 'two\n'})
        (self.copy / 'tools/a.sh').write_text('mine\n')
        with self.assertRaisesRegex(ValueError, 'tools/a.sh'):
            self.update()
        self.assertEqual('mine\n', (self.copy / 'tools/a.sh').read_text())

    def test_update_does_not_write_through_a_linked_folder(self):
        self.update()
        self.publish({'AGENTS.md': rules('Be brief.')})
        self.update()
        skills = self.copy / 'submodule'
        skills.mkdir()
        (skills / 'a.sh').write_text('mine\n')
        (self.copy / 'tools').rmdir()
        (self.copy / 'tools').symlink_to('submodule')
        with self.assertRaisesRegex(ValueError, 'tools/a.sh'):
            self.update(self.first)
        self.assertEqual('mine\n', (skills / 'a.sh').read_text())
        self.assertIn('Be brief.', (self.copy / 'AGENTS.md').read_text())

    def test_agents_file_needs_its_markers(self):
        (self.copy / 'AGENTS.md').write_text('# Game\n')
        with self.assertRaisesRegex(ValueError, 'needs one line'):
            self.update()


class SharedFilesTest(unittest.TestCase):
    def test_listed_files_exist_and_name_only_files_that_every_copy_has(self):
        paths = shared.listed(ROOT)
        self.assertEqual(sorted(set(paths)), paths)
        for path in paths:
            shared.digest(ROOT, path)
            if path.endswith('.md'):
                text = (ROOT / path).read_text(encoding='utf-8')
                text = shared.rules(text) if path == shared.RULES else text
                named = re.findall(r'(?<![\w./-])((?:scripts|docs)/[\w./-]*\.\w+)', text)
                self.assertEqual(set(), set(named) - set(paths), path)


if __name__ == '__main__':
    unittest.main()
