import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { Tools } from '../server/tools.ts'
import type { Tool } from '../shared/types.ts'
import { hideAgents, makeHome, removeHome } from './world.ts'

let home: string
let asked: string[]
const real = globalThis.fetch

beforeEach(() => {
  home = makeHome().home
  asked = []
  const answers: Record<string, string> = {
    'registry.npmjs.org': '{"latest": "9.9.9", "stable": "3.0.0"}',
    'api.github.com': '{"tag_name": "1.0.0"}',
  }
  globalThis.fetch = (async (address: string) => {
    asked.push(address)
    const answer = answers[new URL(address).host]
    return new Response(answer ?? '', { status: answer ? 200 : 404 })
  }) as typeof fetch
  hideAgents(home)
  fs.mkdirSync(path.join(home, 'agent-hub'))
})
afterEach(() => {
  globalThis.fetch = real
  removeHome(home)
})

const check = async () => {
  const tools = new Tools(() => {})
  await tools.check()
  return tools
}
const get = (tools: Tools, id: string) => tools.list.find(tool => tool.id === id) as Tool
const settings = (value: object) => {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  fs.writeFileSync(path.join(home, '.claude/settings.json'), JSON.stringify(value))
}

test('each agent shows what it is and what it needs', async () => {
  const tools = await check()
  const claude = get(tools, 'claude')
  assert.deepEqual([claude.version, claude.newest, claude.isSignedIn, claude.isBusy], ['2.0.0', '9.9.9', true, false])
  assert.deepEqual(claude.next, { does: 'update', command: 'claude update' })
  const grok = get(tools, 'grok')
  assert.deepEqual([grok.version, grok.newest, grok.next?.does], [null, null, 'install']) // also when the newest is unknown
  assert.equal(tools.list.length, 4)
})

test('the newest version is the one that an update would bring', async () => {
  settings({ autoUpdatesChannel: 'stable' })
  assert.equal(get(await check(), 'claude').newest, '3.0.0')
  fs.writeFileSync(path.join(home, 'claude-version'), '3.0.0 (Claude Code)')
  assert.equal(get(await check(), 'claude').next, null)
  fs.writeFileSync(path.join(home, 'claude-version'), '10.0.0 (Claude Code)') // newer, though "1" comes before "3"
  assert.equal(get(await check(), 'claude').next, null)
})

test('to sign in, a terminal opens with the command of the agent itself', async () => {
  fs.writeFileSync(path.join(home, 'claude-login'), '{"loggedIn": false}')
  const tools = await check()
  assert.deepEqual(get(tools, 'claude').next, { does: 'sign in', command: 'claude auth login' })
  await tools.press('claude')
  const script = path.join(home, 'agent-hub/terminal.sh')
  const { until } = await import('./world.ts')
  await until(() => fs.existsSync(path.join(home, 'terminal')) && fs.readFileSync(path.join(home, 'terminal'), 'utf8'))
  assert.equal(fs.readFileSync(path.join(home, 'terminal'), 'utf8').trim(), `-w new wsl.exe -d Test -- bash ${script}`)
  assert.match(fs.readFileSync(script, 'utf8'), /^claude auth login$/m)
  assert.match(get(tools, 'claude').said?.text ?? '', /terminal window/)
})

test('an update runs, and then the agent has to answer', async () => {
  const tools = await check()
  await tools.press('claude')
  const { version, next, said, isBusy } = get(tools, 'claude')
  assert.deepEqual([version, next, said?.isError, isBusy], ['9.9.9', null, false, false])
})

test('an update that fails says why, and can be tried again', async () => {
  fs.writeFileSync(path.join(home, 'broken'), '')
  const tools = await check()
  await tools.press('claude')
  const { version, next, said } = get(tools, 'claude')
  assert.deepEqual([version, next?.does, said], ['2.0.0', 'update', { isError: true, text: 'No space left' }])
})

test('a look at the agents during an update does not free the button', async () => {
  fs.writeFileSync(path.join(home, 'slow'), '')
  const tools = await check()
  const update = tools.press('claude')
  await tools.check()
  assert.equal(get(tools, 'claude').isBusy, true)
  await update
  assert.deepEqual([get(tools, 'claude').isBusy, get(tools, 'claude').version], [false, '9.9.9'])
})

test('a second press while it is busy does nothing', async () => {
  const tools = await check()
  const first = tools.press('claude')
  assert.equal(get(tools, 'claude').isBusy, true)
  await tools.press('claude')
  await first
  const updates = fs.readFileSync(path.join(home, 'started'), 'utf8').match(/claude update/g)
  assert.equal(updates?.length, 1)
  await tools.press('unknown')
})
