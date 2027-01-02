import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import type { Chat } from '../server/chat.ts'
import { Helpers, SubAgent } from '../server/helpers.ts'
import type { Is, Item } from '../shared/types.ts'
import { CLAUDE, makeHome, removeHome } from './world.ts'

let home: string
let logs: string
let folder: string
let chat: Chat
let is: Is
let over: string[]

beforeEach(() => {
  home = makeHome().home
  logs = path.join(home, '.claude/projects/-tea')
  folder = path.join(logs, CLAUDE, 'subagents')
  is = 'working'
  over = []
  const session = { claude: CLAUDE }
  const isOver = (id: string) => over.includes(id)
  const fake = { home: path.join(home, 'session'), isRunning: true, session, state: () => ({ is }), isOver }
  chat = fake as unknown as Chat
  startProgram(new Date(Date.now() - 60_000))
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(logs, `${CLAUDE}.jsonl`), '')
})
afterEach(() => removeHome(home))

const startProgram = (at: Date) => {
  const file = path.join(chat.home, 'program/process.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '{}')
  fs.utimesSync(file, at, at)
}
const line = (value: object) => `${JSON.stringify({ isSidechain: true, ...value })}\n`
const asked = (text: string) => line({ type: 'user', message: { content: text } })
const say = (text: string) => line({ type: 'assistant', message: { id: text, content: [{ type: 'text', text }] } })
const call = (id: string) => {
  const content = [{ type: 'tool_use', id, name: 'Bash', input: { command: 'sleep 9' } }]
  return line({ type: 'assistant', message: { id: `m-${id}`, content } })
}
const write = (id: string, about: object, log = asked('Look')) => {
  fs.writeFileSync(path.join(folder, `agent-${id}.jsonl`), log)
  const meta = { agentType: 'Explore', description: `Job ${id}`, toolUseId: `call-${id}`, ...about }
  fs.writeFileSync(path.join(folder, `agent-${id}.meta.json`), JSON.stringify(meta))
}
const look = async () => {
  const helpers = new Helpers(chat)
  await helpers.look()
  return helpers
}
const states = async () => (await look()).list.map(({ id, state }) => `${id} ${state}`)
const texts = (items: Item[]) => items.flatMap(item => ('text' in item ? [item.text] : []))

test('each sub-agent is listed with its job, its state and the one that started it', async () => {
  write('a', { finished: true })
  await new Promise(resolve => setTimeout(resolve, 20))
  write('b', { parentAgentId: 'a', description: '' })
  const { list } = await look()
  const first = { id: 'b', call: 'call-b', parent: 'a', name: 'Explore', state: 'working' }
  assert.deepEqual(list, [
    { ...first, about: 'at work, under 1 min' },
    { id: 'a', call: 'call-a', parent: null, name: 'Job a', state: 'done', about: 'done, under 1 min' },
  ])
})

test('one that never finished counts as stopped when its session is not at work', async () => {
  write('a', {})
  assert.deepEqual(await states(), ['a working'])
  is = 'waiting' // for an answer of the owner, maybe to this one
  assert.deepEqual(await states(), ['a working'])
  is = 'idle'
  assert.deepEqual(await states(), ['a stopped'])
  is = 'working'
  startProgram(new Date(Date.now() + 1000)) // another program than the one it ran in
  assert.deepEqual(await states(), ['a stopped'])
})

test('one that was stopped stays so when its session goes on, with all that it started', async () => {
  for (const [id, parentAgentId] of [
    ['a', null],
    ['b', 'a'],
    ['c', 'b'],
    ['d', null],
  ]) {
    write(id!, { parentAgentId })
  }
  over = ['a']
  assert.deepEqual((await states()).sort(), ['a stopped', 'b stopped', 'c stopped', 'd working'])
})

test('one that is done can go on again', async () => {
  write('a', { finished: true })
  const helpers = await look()
  assert.equal(helpers.list[0].state, 'done')
  write('a', {}, asked('Look') + asked('And now the other room'))
  fs.utimesSync(path.join(folder, 'agent-a.jsonl'), new Date(), new Date(Date.now() + 1000))
  await helpers.look()
  assert.equal(helpers.list[0].state, 'working')
})

test('one of a session that is open in another program is at work while it writes', async () => {
  Object.assign(chat, { isRunning: false })
  write('a', {})
  assert.deepEqual(await states(), ['a stopped'])
  const start = fs.readFileSync(`/proc/${process.ppid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')[19]
  const open = { pid: process.ppid, procStart: start, sessionId: CLAUDE }
  fs.mkdirSync(path.join(home, '.claude/sessions'))
  fs.writeFileSync(path.join(home, '.claude/sessions/1.json'), JSON.stringify(open))
  assert.deepEqual(await states(), ['a working'])
  const before = new Date(Date.now() - 11 * 60_000)
  fs.utimesSync(path.join(folder, 'agent-a.jsonl'), before, before)
  assert.deepEqual(await states(), ['a stopped'])
})

test('a session without sub-agents, without a log or with half-written files has none', async () => {
  fs.writeFileSync(path.join(folder, 'agent-a.meta.json'), '{"agentType"')
  fs.writeFileSync(path.join(folder, 'agent-b.jsonl'), '')
  assert.deepEqual(await states(), [])
  fs.rmSync(path.join(logs, CLAUDE), { recursive: true })
  assert.deepEqual(await states(), [])
  chat.session.claude = null
  assert.deepEqual(await states(), [])
})

test('what a sub-agent does is shown as it works, and to its end', async () => {
  write('a', {}, asked('Look') + say('One') + call('t'))
  const helpers = await look()
  const one = (await SubAgent.find(helpers, 'a'))!
  let told = 0
  one.on('state', () => told++)
  assert.deepEqual(texts(one.items), ['Look', 'One'])
  assert.deepEqual([one.state().kind, one.state().is, one.state().agent], ['helper', 'working', 'claude'])
  fs.appendFileSync(path.join(folder, 'agent-a.jsonl'), say('Two') + say('Three').slice(0, 20))
  await Promise.all([one.follow(), one.follow()]) // two looks at once show nothing twice
  assert.deepEqual(texts(one.items), ['Look', 'One', 'Two'])
  const meta = path.join(folder, 'agent-a.meta.json')
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, 'utf8')), finished: true }))
  await helpers.look()
  await one.follow()
  assert.deepEqual([one.state().is, one.state().about, told], ['idle', 'done, under 1 min', 1])
  const tool = one.items.find(({ kind }) => kind === 'tool') as Extract<Item, { kind: 'tool' }>
  assert.equal(tool.state, 'stopped') // it never answered
})

test('a sub-agent shows the pictures that it looked at', async () => {
  const source = { type: 'base64', media_type: 'image/png', data: 'dGVh' }
  const content = [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'image', source }] }]
  write('a', {}, call('t') + line({ type: 'user', message: { content } }))
  const [step] = (await SubAgent.find(await look(), 'a'))!.items as Extract<Item, { kind: 'tool' }>[]
  assert.deepEqual(
    step.pictures?.map(file => fs.readFileSync(file, 'utf8')),
    ['tea'],
  )
})

test('a picture that fills the end of its log is shown, too', async () => {
  const source = { type: 'base64', media_type: 'image/png', data: 'dGVh'.repeat(1_500_000) } // 6 MB
  const content = [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'image', source }] }]
  write('a', {}, asked('Look') + call('t') + line({ type: 'user', message: { content } }) + say('Done'))
  const { items } = (await SubAgent.find(await look(), 'a'))!
  assert.deepEqual(
    items.map(item => ('text' in item ? item.text : 'pictures' in item && item.pictures?.length)),
    ['Look', 1, 'Done'],
  )
})

test('only the sub-agents of the session can be shown', async () => {
  write('a', {})
  const helpers = await look()
  for (const id of ['b', '../a', '']) {
    assert.equal(await SubAgent.find(helpers, id), null)
  }
})
