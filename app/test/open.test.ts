import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { promisify } from 'node:util'

import { hideAgents, makeHome, removeHome, until } from './world.ts'

const OPEN = path.join(import.meta.dirname, '../server/open.ts')
const OFFLINE = '--import=data:text/javascript,globalThis.fetch=()=>Promise.reject(Error())' // no look for new versions
let home: string

beforeEach(() => {
  home = makeHome().home
  hideAgents(home)
  fs.mkdirSync(path.join(home, 'agent-hub'))
  const browser = path.join(home, 'browser')
  fs.writeFileSync(
    browser,
    '#!/usr/bin/env bash\necho "$1" >"$HOME/window.new"; mv "$HOME/window.new" "$HOME/window"',
    {
      mode: 0o755,
    },
  )
  fs.writeFileSync(path.join(home, 'agent-hub/app.json'), JSON.stringify({ port: 0, browser }))
})
afterEach(async () => {
  await hub('end')
  removeHome(home)
})

const hub = async (what: string) => {
  const env = { ...process.env, XDG_RUNTIME_DIR: home, NODE_OPTIONS: OFFLINE }
  return (await promisify(execFile)(process.execPath, [OPEN, what], { env })).stdout.trim()
}
const enter = async (address: string) => {
  const [place, code] = address.split('/#')
  return (await fetch(`${place}/api/enter`, { method: 'POST', body: JSON.stringify({ code }) })).status
}

test('the command starts Agent Hub once, and gives every window an address of its own', async () => {
  const [first, second] = [await hub('address'), await hub('address')]
  assert.notEqual(first, second)
  assert.equal(new URL(first).host, new URL(second).host) // the same program
  assert.deepEqual([await enter(first), await enter(second)], [200, 200])
})

test('after an end and a restart it works again at once', async () => {
  const before = await hub('address')
  await hub('end')
  await assert.rejects(enter(before))
  await hub('address')
  await hub('restart')
  const window = path.join(home, 'window')
  await until(() => fs.existsSync(window))
  const address = fs.readFileSync(window, 'utf8').trim()
  assert.match(address, /^--app=http/)
  assert.equal(await enter(address.replace('--app=', '')), 200)
})

test('other words show what can be done', async () => {
  assert.match(await hub('help'), /agent-hub restart/)
  await assert.rejects(hub('nothing'))
})
