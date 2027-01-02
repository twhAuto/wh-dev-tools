import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'

import { AcpChat, readAntigravityModels, readGrokModels } from '../server/acp.ts'
import type { Session } from '../server/chat.ts'
import type { Answer, Is, Item } from '../shared/types.ts'
import { makeHome, removeHome, until } from './world.ts'

const STUBS = path.join(import.meta.dirname, 'stubs/acp')

let home: string
let project: string
let chats: AcpChat[]

beforeEach(() => {
  ;({ home, project } = makeHome())
  chats = []
})
afterEach(() => {
  chats.forEach(chat => chat.leave())
  removeHome(home)
})

const make = (more: Partial<Session> = {}) => {
  const session: Session = {
    ...{ id: 'chat', agent: 'grok', claude: null, thread: null, name: null, folder: project, project, mode: 'manual' },
    ...{ model: null, from: null, before: null, isAssistant: false, last: 0, ...more },
  }
  const command = async () => [path.join(STUBS, session.agent === 'grok' ? 'grok' : 'agy')]
  const rest = { rules: () => 'Be kind', command, limits: null, folders: () => [path.join(home, 'more')] }
  const chat = new AcpChat({ session, home: path.join(home, 'chat'), ...rest })
  chats.push(chat)
  return chat
}
const now = (chat: AcpChat, is: Is) => until(() => chat.state().is === is, `${is}, but it is ${chat.state().is}`)
type Asked = Extract<Item, { request: string }>
const open = (chat: AcpChat) => chat.items.find((item): item is Asked => 'isOpen' in item && item.isOpen)!
/** What the chat shows, in short. */
const shown = (chat: AcpChat) =>
  chat.items.map(item => ('text' in item ? item.text : 'state' in item ? `${item.tool} ${item.state}` : item.kind))
const ask = async (chat: AcpChat, words: string) => {
  await chat.send(words)
  await now(chat, 'idle')
  return shown(chat).at(-1)!
}
/** What the program was started with, and what it was told. */
const told = async (chat: AcpChat): Promise<{ args: string[]; got: unknown[][] }> =>
  JSON.parse(await ask(chat, 'parameters'))

test('an answer streams in and is one text, and the session gets its name from the agent', async () => {
  const chat = make()
  await chat.load()
  const seen: string[] = []
  chat.on('item', item => item.kind === 'text' && seen.push(item.text))
  const sending = chat.send('hello')
  await now(chat, 'working') // it says so while the program still starts
  await sending
  await now(chat, 'idle')
  assert.deepEqual(seen, ['Hel', 'Hello'])
  assert.deepEqual(shown(chat), ['hello', 'Hello'])
  assert.deepEqual(chat.state(), {
    ...{ kind: 'chat', agent: 'grok', from: null, goesOn: null, isCopy: false, isUntouched: false, is: 'idle' },
    ...{ name: 'hello', folder: project, mode: 'manual', model: 'large', models: [] },
  })
  assert.deepEqual(chat.session.thread, { id: 'pot', log: null })
})

test('each agent hears the rules and the mode in its own way', async () => {
  const own = path.join(home, 'chat/files')
  const session = { cwd: project, mcpServers: [] }
  const grok = await told(make({ mode: 'auto' }))
  assert.deepEqual(grok.args, ['--permission-mode', 'auto', 'agent', '--no-leader', 'stdio'])
  assert.deepEqual(grok.got, [['session/new', { ...session, _meta: { rules: 'Be kind' } }]])
  const agy = await told(make({ agent: 'antigravity', mode: 'acceptEdits', model: 'small' }))
  assert.deepEqual(agy.args, ['acp'])
  const meta = { antigravity: { systemPrompt: { append: 'Be kind' } } }
  assert.deepEqual(agy.got, [
    ['session/new', { ...session, _meta: meta, additionalDirectories: [own, path.join(home, 'more')] }],
    ['session/set_mode', 'accept-edits'],
    ['session/set_model', 'small'],
  ])
})

test('Grok takes a new mode only when nothing it started still has the old one', async () => {
  const chat = make({ mode: 'auto' })
  await chat.send('write')
  await now(chat, 'waiting')
  assert.throws(() => chat.setMode('manual'), /cannot change the mode during its work/)
  assert.equal(chat.state().mode, 'auto')
  await chat.answer(open(chat).id, { allow: true })
  await now(chat, 'idle')
  chat.setMode('manual')
  assert.equal((await told(chat)).args[1], 'default')
})

test('a new mode and model hold at once, and Grok starts again for a new mode', async () => {
  const agy = make({ agent: 'antigravity' })
  await ask(agy, 'hello')
  agy.setMode('plan')
  agy.setModel('small')
  assert.deepEqual([agy.state().mode, agy.state().model], ['plan', 'small'])
  assert.deepEqual((await told(agy)).got.slice(-2), [
    ['session/set_mode', 'plan'],
    ['session/set_model', 'small'],
  ])
  const grok = make({ model: 'small' })
  await ask(grok, 'hello')
  assert.throws(() => grok.setMode('plan'), /no such mode/)
  grok.setMode('auto')
  const { args, got } = await told(grok)
  assert.equal(args[1], 'auto')
  assert.deepEqual(
    got.map(([method]) => method),
    ['session/resume', 'session/set_model'],
  )
  grok.setModel('huge')
  await until(() => grok.state().model === 'large') // what really answers
  assert.equal(shown(grok).at(-1), 'Invalid params (unknown model id)')
})

const answers: [string, Answer, object, Partial<Asked>][] = [
  [
    'write',
    { allow: true },
    { outcome: 'selected', optionId: 'allow' },
    { tool: 'Edit', about: '', always: [{ type: 'allow edits here for this session' }] },
  ],
  ['write', { allow: true, always: true }, { outcome: 'selected', optionId: 'allow-edits-session' }, {}],
  [
    'command',
    { allow: true },
    { outcome: 'selected', optionId: 'allow' },
    { tool: 'Bash', about: 'List x', input: { command: 'ls /x', Cwd: '/x' }, always: [] }, // it may last longer
  ],
  ['command', { allow: false }, { outcome: 'selected', optionId: 'deny' }, {}],
]
for (const [scene, answer, outcome, card] of answers) {
  test(`${scene}, answered with ${JSON.stringify(answer)}`, async () => {
    const chat = make({ agent: scene === 'write' ? 'grok' : 'antigravity' })
    await chat.send(scene)
    await now(chat, 'waiting')
    const asked = open(chat)
    for (const [name, value] of Object.entries(card)) {
      assert.deepEqual(asked[name as keyof Asked], value)
    }
    if (scene === 'write') {
      assert.deepEqual(asked.input, { changes: [{ path: path.join(project, 'a.txt'), diff: '-tea\n+pot' }] })
    }
    await assert.rejects(chat.send('hello'), /before its question is answered/)
    await chat.answer(asked.id, answer)
    await chat.answer(asked.id, { allow: true }) // too late
    await now(chat, 'idle')
    assert.deepEqual(JSON.parse(shown(chat).at(-1)!), outcome)
    const done = chat.items.find(({ id }) => id === asked.id) as Asked
    assert.deepEqual([done.isOpen, done.answer], [false, { allow: answer.allow, always: answer.always ?? false }])
  })
}

test('a refusal with a reason is heard before the reason comes', async () => {
  const chat = make()
  await chat.send('write')
  await now(chat, 'waiting')
  await chat.answer(open(chat).id, { allow: false, message: 'hello' })
  await now(chat, 'idle')
  assert.deepEqual(shown(chat), ['write', 'Edit failed', 'ask', 'hello', 'Hello'])
})

test('a step says what it does and what came of it', async () => {
  const chat = make({ agent: 'antigravity' })
  await chat.send('command')
  await now(chat, 'waiting')
  await chat.answer(open(chat).id, { allow: true })
  await now(chat, 'idle')
  const { id, ...step } = chat.items[1]
  const input = { command: 'ls /x', Cwd: '/x' }
  assert.deepEqual(step, { kind: 'tool', tool: 'Bash', about: 'List x', input, state: 'failed', result: 'a b' })
})

test('a message during the work joins it, and it is done when both are answered', async () => {
  const chat = make()
  await chat.send('long')
  await chat.send('tea')
  await now(chat, 'idle')
  assert.deepEqual(shown(chat), ['long', 'tea', 'Bash done', 'Also tea'])
})

test('stop ends the work, a question and a command that went on', async () => {
  const chat = make()
  await chat.send('long')
  await until(() => chat.items.length === 2)
  chat.stop()
  await now(chat, 'idle')
  assert.deepEqual(shown(chat), ['long', 'Bash failed', 'Stopped.'])
  await chat.send('write')
  await now(chat, 'waiting')
  chat.stop()
  await now(chat, 'idle')
  assert.deepEqual([open(chat), shown(chat).at(-1)], [undefined, 'Stopped.'])
  await chat.send('background')
  await now(chat, 'background')
  await now(chat, 'idle')
  assert.equal(shown(chat).at(-1), 'Bash done')
  assert.equal(chat.isRunning, true)
  await chat.send('background')
  await now(chat, 'background')
  chat.stop()
  await until(() => !chat.isRunning)
  assert.equal(chat.state().is, 'idle')
})

test('what goes wrong is said, and what Agent Hub does not know is answered', async () => {
  const chat = make()
  assert.equal(await ask(chat, 'refuse'), 'Grok does not want to answer this.')
  assert.equal(await ask(chat, 'limit'), 'Internal error (No more tokens)')
  assert.equal(await ask(chat, 'other'), 'Agent Hub does not know this request')
  assert.match(await ask(chat, 'crash'), /^Grok ended before it was done .*out of memory/s)
  assert.equal(await ask(chat, 'hello'), 'Hello')
})

test('a message that did not reach the agent is not shown, and the reason is told', async () => {
  const chat = make()
  fs.writeFileSync(path.join(home, 'acp-signed-out'), '')
  await assert.rejects(chat.send('hello'), /Authentication required/)
  await until(() => !chat.isRunning)
  fs.writeFileSync(path.join(home, 'acp-broken'), '')
  await assert.rejects(chat.send('hello'), /Grok ended before it was done/)
  assert.deepEqual([chat.items, chat.state().is, chat.session.thread], [[], 'idle', null])
  fs.rmSync(path.join(home, 'acp-signed-out'))
  fs.rmSync(path.join(home, 'acp-broken'))
  assert.equal(await ask(chat, 'hello'), 'Hello')
})

test('the agent tells what was said before, with pictures', async () => {
  const picture = 'data:image/png;base64,dGVh'
  const first = make()
  await first.send('', [picture])
  await now(first, 'idle')
  assert.equal(first.session.name, 'Picture')
  await first.send('look', [picture, picture])
  await now(first, 'idle')
  await ask(first, 'hello')
  first.close()
  await until(() => !first.isRunning)
  const next = make(first.session)
  await next.load()
  const plain = (chat: AcpChat) => chat.items.map(({ id, ...item }) => ({ ...item, message: undefined }))
  assert.deepEqual(plain(next), plain(first))
  assert.equal(next.isRunning, false)
  assert.equal(next.state().model, 'large')
  const { got } = await told(next)
  assert.equal(got[0][0], 'session/resume')
})

test('earlier messages that cannot be read are no reason to stop', async () => {
  const chat = make({ thread: { id: 'pot', log: null } })
  await chat.load()
  assert.deepEqual(shown(chat), ['The earlier messages could not be read: Session not found'])
  assert.equal(await ask(chat, 'hello'), 'Hello')
})

test('the chat says that the earlier messages are not complete, also when it knows the last ones', async () => {
  const first = make()
  await ask(first, 'hello')
  await first.send('write')
  await now(first, 'waiting')
  first.leave()
  fs.writeFileSync(path.join(home, 'acp-half'), '')
  const next = make(first.session)
  next.resume()
  await next.load()
  assert.equal(shown(next)[0], 'The earlier messages could not be read: The connection broke')
  assert.deepEqual(shown(next).slice(1), ['hello', 'Hello', 'write', 'Edit running', 'ask'])
})

test('the next Agent Hub takes over during the work, and shows everything once', async () => {
  const first = make()
  await ask(first, 'hello')
  first.close()
  await until(() => !first.isRunning)
  await ask(first, 'hello')
  await first.send('write')
  await now(first, 'waiting')
  first.leave()
  const next = make(first.session)
  assert.equal(next.resume(), true)
  await next.load()
  assert.deepEqual(shown(next), ['hello', 'Hello', 'hello', 'Hello', 'write', 'Edit running', 'ask'])
  await next.answer(open(next).id, { allow: true })
  await now(next, 'idle')
  assert.deepEqual(JSON.parse(shown(next).at(-1)!), { outcome: 'selected', optionId: 'allow' })
  next.setMode('auto') // it knows which mode the program has
  assert.equal((await told(next)).args[1], 'auto')
})

test('the models are known without a session', async () => {
  assert.deepEqual(await readGrokModels(path.join(STUBS, 'grok')), [
    { value: 'large', name: 'Large', about: 'Slow' },
    { value: 'small', name: 'Small', about: '' },
  ])
  assert.deepEqual(await readAntigravityModels(path.join(STUBS, 'agy')), [
    { value: 'large', name: 'Large (High)', about: '' },
    { value: 'small', name: 'Small (Low)', about: '' },
  ])
})
