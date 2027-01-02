import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { Tools } from '../server/tools.ts'
import type { Tool } from '../shared/types.ts'
import { hideAgents, makeHome, removeHome, until } from './world.ts'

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
  assert.equal(tools.list.length, 6)
})

test('GitHub and Notion say whether they are ready, and Notion has buttons', async () => {
  let tools = await check()
  const github = get(tools, 'github')
  assert.deepEqual([github.version, github.isSignedIn, github.next], ['2.45.0', true, null])
  const notion = get(tools, 'notion')
  assert.deepEqual([notion.version, notion.newest, notion.isSignedIn], ['1.0.0', '9.9.9', false])
  assert.deepEqual(notion.next, { does: 'sign in', command: 'NOTION_KEYRING=0 ntn login' })
  fs.writeFileSync(path.join(home, 'github-error'), 'error connecting to api.github.com')
  fs.mkdirSync(path.join(home, 'notion'))
  fs.writeFileSync(path.join(home, 'notion/v1_users_me.json'), '{}')
  tools = await check()
  assert.deepEqual([get(tools, 'github').isSignedIn, get(tools, 'github').next], [null, null]) // nobody knows
  fs.writeFileSync(path.join(home, 'github-error'), 'To get started with GitHub CLI, please run:  gh auth login')
  assert.deepEqual(get(await check(), 'github').next, { does: 'sign in', command: 'gh auth login' })
  assert.deepEqual([get(tools, 'notion').isSignedIn, get(tools, 'notion').next?.does], [true, 'update'])
  const { PATH } = process.env
  // A script that signs agents in as somebody else is not what the owner signs in to.
  fs.mkdirSync(path.join(home, 'bin'))
  fs.writeFileSync(path.join(home, 'bin/gh'), '#!/bin/sh\nexec false "$@"\n', { mode: 0o700 })
  process.env.PATH = `${path.join(home, 'bin')}:${PATH}`
  const { version, next } = get(await check(), 'github')
  const own = path.join(import.meta.dirname, 'stubs/gh')
  assert.deepEqual([version, next], ['2.45.0', { does: 'sign in', command: `'${own}' auth login` }])
  process.env.PATH = home
  tools = await check()
  process.env.PATH = PATH
  assert.deepEqual([get(tools, 'github').version, get(tools, 'github').next], [null, null])
  assert.deepEqual(get(tools, 'notion').next, { does: 'install', command: 'npm install -g ntn' })
})

test('the newest version is the one that an update would bring', async () => {
  settings({ autoUpdatesChannel: 'stable' })
  assert.equal(get(await check(), 'claude').newest, '3.0.0')
  fs.writeFileSync(path.join(home, 'claude-version'), '3.0.0 (Claude Code)')
  assert.equal(get(await check(), 'claude').next, null)
  fs.writeFileSync(path.join(home, 'claude-version'), '10.0.0 (Claude Code)') // newer, though "1" comes before "3"
  assert.equal(get(await check(), 'claude').next, null)
})

/** Press Sign in, and return the file that the terminal window would run. */
const signIn = async (tools: Tools) => {
  const terminal = path.join(home, 'terminal')
  fs.rmSync(terminal, { force: true })
  await tools.press('claude')
  await until(() => fs.existsSync(terminal) && fs.readFileSync(terminal, 'utf8'))
  const [, script] = /^-w new wsl\.exe -d Test -- bash (.*)\n$/.exec(fs.readFileSync(terminal, 'utf8')) ?? []
  return script
}

test('to sign in, a terminal opens with the command of the agent itself, and the end is noticed', async () => {
  fs.writeFileSync(path.join(home, 'claude-login'), '{"loggedIn": false}')
  const tools = await check()
  assert.deepEqual(get(tools, 'claude').next, { does: 'sign in', command: 'claude auth login' })
  const script = await signIn(tools)
  assert.equal(path.dirname(script), path.join(home, 'agent-hub'))
  assert.match(fs.readFileSync(script, 'utf8'), /^claude auth login$/m)
  assert.match(get(tools, 'claude').said?.text ?? '', /terminal window/)
  const shown = execFileSync('bash', [script], { input: '\n', encoding: 'utf8' })
  assert.match(shown, /^\$ claude auth login\n/)
  await until(() => get(tools, 'claude').isSignedIn)
  await until(() => get(tools, 'claude').said?.text === 'You are signed in.')
  assert.equal(get(tools, 'claude').next?.does, 'update')
})

test('a sign-in that did not finish says so, and can be tried again', async () => {
  fs.writeFileSync(path.join(home, 'claude-login'), '{"loggedIn": false}')
  fs.writeFileSync(path.join(home, 'broken'), '')
  const tools = await check()
  execFileSync('bash', [await signIn(tools)], { input: '\n', stdio: 'pipe' })
  await until(() => get(tools, 'claude').said?.isError)
  assert.deepEqual([get(tools, 'claude').next?.does, get(tools, 'claude').isBusy], ['sign in', false])
  assert.equal(path.dirname(await signIn(tools)), path.join(home, 'agent-hub'))
})

test('a terminal window that is closed counts as the end of the sign-in', async () => {
  fs.writeFileSync(path.join(home, 'claude-login'), '{"loggedIn": false}')
  const script = await signIn(await check())
  fs.writeFileSync(script, fs.readFileSync(script, 'utf8').replace(/^claude auth login$/m, 'sleep 60'))
  const terminal = spawn('bash', [script], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
  await once(terminal.stdout, 'data')
  process.kill(-(terminal.pid as number), 'SIGHUP')
  await until(() => !fs.existsSync(script))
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
