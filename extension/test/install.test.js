'use strict'
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

// What the code command can do: install, or nothing, with or without saying so.
const INSTALLS = 'case "$1" in --install-extension) cp "$2" "$0.installed";; *) echo "wh-dev-tools.agent-hub@$(cat "$0.installed")";; esac'
const OLD = 'case "$1" in --list-extensions) echo "wh-dev-tools.agent-hub@0.1.0";; esac'

const install = code => {
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-'))
  try {
    const bin = path.join(clone, 'bin')
    fs.mkdirSync(bin)
    fs.mkdirSync(path.join(clone, 'extension'))
    fs.copyFileSync(path.join(__dirname, '../install.sh'), path.join(clone, 'extension/install.sh'))
    const program = (name, text) => text && fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 })
    program('npx', 'echo "$4" > agent-hub.vsix') // stands for the packer: keeps only the version
    program('code', code)
    const ran = spawnSync('bash', [path.join(clone, 'extension/install.sh')], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin` } })
    return { ...ran, home: JSON.parse(fs.readFileSync(path.join(clone, 'extension/home.json'), 'utf8')).folder, clone }
  } finally {
    fs.rmSync(clone, { recursive: true })
  }
}

test('the extension is installed and knows its clone', () => {
  const { status, stdout, home, clone } = install(INSTALLS)
  assert.equal(status, 0)
  assert.match(stdout, /Installed version 0\.1\.\d+\. Now run "Developer: Reload Window"/)
  assert.equal(home, clone)
})

test('an install that did not happen is not called a success', () => {
  for (const code of [OLD, `${OLD}; exit 1`, 'echo "Only in a VS Code terminal."', 'exit 1']) {
    const { status, stdout, stderr } = install(code)
    assert.equal(status, 1, code)
    assert.match(stderr, /NOT INSTALLED[^]*Open a new terminal/)
    assert.doesNotMatch(stdout, /Reload Window/)
  }
})
