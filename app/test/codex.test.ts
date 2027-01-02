import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import type { Session } from '../server/chat.ts'
import { CodexChat, itemOf, readCodexModels } from '../server/codex.ts'
import { programsWithFile } from '../server/computer.ts'
import type { Answer, Is, Item } from '../shared/types.ts'
import { makeHome, removeHome, until } from './world.ts'

const CODEX = path.join(import.meta.dirname, 'stubs/codex')

let home: string
let project: string
let log: string
let chats: CodexChat[]

beforeEach(() => {
  ;({ home, project } = makeHome())
  log = path.join(home, 'pot.jsonl')
  fs.writeFileSync(log, '')
  turns()
  chats = []
})
afterEach(() => {
  chats.forEach(chat => chat.leave())
  removeHome(home)
})

/** What the stand-in says about the earlier turns, latest first as the real one. */
const turns = (...all: object[]) => fs.writeFileSync(path.join(home, 'codex-turns.json'), JSON.stringify(all))
const turn = (id: string, items: object[], more = {}) => ({ id, items, status: 'completed', error: null, ...more })
const you = (text: string) => ({ type: 'userMessage', id: 'item-1', content: [{ type: 'text', text }] })
const text = (words: string) => ({ type: 'agentMessage', id: 'item-2', text: words })
const shell = (more: object) => ({
  type: 'commandExecution',
  id: 'item-3',
  command: 'ls',
  status: 'completed',
  ...more,
})

const make = (more: Partial<Session> & { rest?: number } = {}) => {
  const { rest, ...fields } = more
  const session: Session = {
    ...{ id: 'chat', agent: 'codex', claude: null, thread: { id: 'pot', log }, name: 'Pot', folder: project, project },
    ...{ mode: 'manual', model: null, from: 'codex', before: null, isAssistant: false, last: 0, ...fields },
  }
  const command = async () => [CODEX]
  const chat = new CodexChat({
    session,
    home: path.join(home, 'chat'),
    rules: () => 'Be kind',
    command,
    limits: null,
    folders: () => [],
    rest,
  })
  chats.push(chat)
  return chat
}
const now = (chat: CodexChat, is: Is) => until(() => chat.state().is === is, `${is}, but it is ${chat.state().is}`)
type Asked = Extract<Item, { request: string }>
const open = (chat: CodexChat) => chat.items.find((item): item is Asked => 'isOpen' in item && item.isOpen)!
/** What the chat shows, in short. */
const shown = (chat: CodexChat) =>
  chat.items.map(item => ('text' in item ? item.text : 'state' in item ? `${item.tool} ${item.state}` : item.kind))
const ask = async (chat: CodexChat, words: string) => {
  await chat.send(words)
  await now(chat, 'idle')
  return shown(chat).at(-1)!
}
/** What the program was told, without the words: first when the session was opened, then with each message. */
const told = async (chat: CodexChat) => JSON.parse(await ask(chat, 'parameters'))

test('an answer streams in and is shown once, and so is what the owner sent', async () => {
  const chat = make()
  await chat.load()
  const seen: string[] = []
  chat.on('item', item => item.kind === 'text' && seen.push(item.text))
  await ask(chat, 'hello')
  assert.deepEqual(seen, ['Hel', 'Hello', 'Hello'])
  assert.deepEqual(shown(chat), ['hello', 'Hello'])
  const state = chat.state()
  assert.deepEqual(state, {
    ...{ kind: 'chat', agent: 'codex', from: 'codex', goesOn: null, isCopy: false, isUntouched: false },
    ...{ is: 'idle', name: 'Pot', folder: project, mode: 'manual', model: 'astra', models: [] },
  })
})

test('the same session goes on, and the owner gets every question', async () => {
  const chat = make()
  const [first, second] = await told(chat)
  const rights = { approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'workspace-write' }
  assert.deepEqual(first, { threadId: 'pot', excludeTurns: true, cwd: project, ...rights })
  assert.deepEqual(second, { threadId: 'pot', approvalPolicy: 'untrusted' })
})

test('a session of Agent Hub starts with its rules, and stays the same one', async () => {
  const chat = make({ from: null, thread: null, name: null })
  await chat.load()
  assert.deepEqual(chat.items, [])
  chat.setModel('small')
  const [[method, first], second] = await told(chat)
  const rights = { approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'workspace-write' }
  const own = { 'sandbox_workspace_write.writable_roots': [path.join(home, 'chat/files')] }
  const more = { ...rights, developerInstructions: 'Be kind', config: own }
  assert.deepEqual([method, first], ['thread/start', { cwd: project, ...more }])
  assert.deepEqual(second, { threadId: 'new-pot', approvalPolicy: 'untrusted', model: 'small' })
  assert.deepEqual(chat.session.thread, { id: 'new-pot', log: path.join(home, 'new-pot.jsonl') })
  chat.close()
  assert.deepEqual((await told(chat))[0], { threadId: 'new-pot', excludeTurns: true, cwd: project, ...more })
})

test('a copy of a session shows what was said, and leaves the session alone', async () => {
  turns(turn('t1', [you('before')]))
  const before = { agent: 'codex' as const, id: 'pot', name: 'Pot', folder: project, log }
  const chat = make({ from: null, thread: null, before })
  await chat.load()
  assert.deepEqual([shown(chat), chat.state().isCopy], [['before'], true])
  const [[method, { threadId }]] = await told(chat)
  assert.deepEqual([method, threadId, chat.session.thread?.id], ['thread/fork', 'pot', 'new-pot'])
})

test('a session that cannot start gives the message back', async () => {
  fs.writeFileSync(path.join(home, 'codex-lost'), '')
  const chat = make({ from: null, thread: null })
  await assert.rejects(chat.send('hello'), /no rollout found/)
  await until(() => !chat.isRunning)
  assert.deepEqual([chat.items, chat.state().is], [[], 'idle'])
})

test('a new mode and model come with the next message, and the model only once', async () => {
  const chat = make()
  const models = await readCodexModels([CODEX])
  assert.deepEqual(models[1], { value: 'small', name: 'SMALL', about: 'About small', effort: 'low' })
  assert.equal(models.length, 2) // not the hidden one
  chat.offer(models)
  await chat.load()
  await ask(chat, 'hello')
  chat.setMode('auto')
  chat.setModel('small')
  assert.deepEqual([chat.state().mode, chat.state().model], ['auto', 'small'])
  const last = (await told(chat)).at(-1)
  assert.deepEqual(last, { threadId: 'pot', approvalPolicy: 'on-request', model: 'small', effort: 'low' })
  assert.deepEqual((await told(chat)).at(-1), { threadId: 'pot', approvalPolicy: 'on-request' })
  assert.deepEqual([chat.state().model, chat.session.model], ['small', null]) // Codex remembers it from now on
  assert.throws(() => chat.setMode('plan'), /no such mode/)
})

test('a picture goes out with the message', async () => {
  const chat = make({ name: null })
  const picture = 'data:image/png;base64,dGVh'
  await chat.send('', [picture])
  await now(chat, 'idle')
  assert.deepEqual(chat.items[0], { id: chat.items[0].id, kind: 'you', text: '', pictures: [picture] })
  assert.equal(chat.session.name, 'Picture')
})

const answers: [string, Answer, object, Partial<Asked>][] = [
  [
    'write',
    { allow: true, always: true },
    { decision: 'acceptForSession' },
    { tool: 'Edit', about: '', always: [{ type: 'these files' }] },
  ],
  [
    'command',
    { allow: true },
    { decision: 'accept' },
    {
      ...{ tool: 'Bash', about: 'curl x', reason: 'To get x' },
      input: { command: "/bin/bash -lc 'curl x'", cwd: '/', network: { host: 'x', protocol: 'https' } },
    },
  ],
  ['command', { allow: false }, { decision: 'decline' }, {}],
  [
    'question',
    { allow: true, answers: { 'Tea?': 'Green', 'Why?': 'It is late' } },
    { answers: { q1: { answers: ['Green'] }, q2: { answers: ['It is late'] } } },
    { kind: 'question' },
  ],
  ['question', { allow: false, message: 'Skipped' }, { answers: {} }, {}],
  [
    'access',
    { allow: true, always: true },
    { permissions: { fileSystem: { read: ['/x'] } }, scope: 'session' },
    { tool: 'more access', input: { fileSystem: { read: ['/x'] } } },
  ],
  ['access', { allow: false }, { permissions: {}, scope: 'turn' }, {}],
  [
    'confirm',
    { allow: true },
    { action: 'accept', content: {}, _meta: null },
    { tool: 'milk', about: 'Buy milk?', input: { tool_params: { litres: 2 } } },
  ],
  ['confirm', { allow: false }, { action: 'decline', content: null, _meta: null }, {}],
]
for (const [scene, answer, result, item] of answers) {
  test(`the owner answers: ${scene}, ${answer.allow ? 'yes' : 'no'}`, async () => {
    const chat = make()
    await chat.send(scene)
    await now(chat, 'waiting')
    const asked = open(chat)
    for (const [name, value] of Object.entries(item)) {
      assert.deepEqual(asked[name as keyof Asked], value)
    }
    await chat.answer(asked.id, answer)
    await now(chat, 'idle')
    assert.deepEqual(JSON.parse(shown(chat).at(-1)!), result)
    const after = chat.items.find(({ id }) => id === asked.id) as Asked
    assert.equal(after.isOpen, false)
    assert.equal(after.answer?.allow, answer.allow)
    assert.deepEqual(after.answer?.answers, answer.allow ? answer.answers : scene === 'question' ? {} : undefined)
    assert.equal(Boolean(after.answer?.always), Boolean(answer.always))
    await chat.answer(asked.id, answer) // in another window
    assert.equal(chat.state().is, 'idle')
  })
}

test('the reason for a no joins the work as a message', async () => {
  const chat = make()
  await chat.send('write')
  await now(chat, 'waiting')
  await chat.answer(open(chat).id, { allow: false, message: 'Use b.txt' })
  await now(chat, 'idle')
  assert.deepEqual(shown(chat), ['write', 'Edit failed', 'ask', 'Use b.txt', 'Also Use b.txt', 'Then not'])
})

test('a question that the page cannot show gets an answer, too', async () => {
  const chat = make()
  assert.match(await ask(chat, 'form'), /does not know this request/)
})

test('a sub-agent stays out of the chat, but what it asks does not', async () => {
  const chat = make()
  await chat.send('helper')
  await now(chat, 'waiting')
  assert.equal(open(chat).input.command, 'ls')
  await chat.answer(open(chat).id, { allow: true })
  await now(chat, 'idle')
  assert.ok(!shown(chat).some(one => one.includes('secret')))
})

test('the owner sees what they allow, also when a sub-agent asks', async () => {
  const chat = make()
  await chat.send('edits')
  await now(chat, 'waiting')
  const first = open(chat)
  assert.deepEqual(first.input, { changes: [{ path: 'b.txt', kind: { type: 'add' }, diff: 'of the helper' }] })
  await chat.answer(first.id, { allow: true })
  await now(chat, 'idle') // the second change was never named, and the owner cannot allow it
  const [why, reply] = shown(chat).slice(-2)
  assert.match(why, /did not say which, so Agent Hub did not allow it/)
  assert.match(reply, /does not know this request/)
  assert.equal(chat.items.filter(item => item.kind === 'ask').length, 1)
})

test('work can be stopped, also before it has begun', async () => {
  const chat = make()
  await chat.send('long')
  await until(() => shown(chat).includes('Bash running'))
  chat.stop()
  await now(chat, 'idle')
  assert.deepEqual(shown(chat), ['long', 'Bash stopped', 'Stopped.'])
  assert.equal(chat.isRunning, true)
  chat.close()
  await until(() => !chat.isRunning)
  await chat.send('long')
  chat.stop()
  await until(() => !chat.isRunning)
  assert.deepEqual(shown(chat).slice(-2), ['long', 'Stopped.'])
  assert.equal(await ask(chat, 'hello'), 'Hello')
})

test('a message that comes when the turn ends is not lost, also when Agent Hub ends', async () => {
  const first = make()
  await first.send('pause') // the turn ends at once, and the next message is heard later
  await first.send('hello')
  await until(() => fs.readFileSync(path.join(home, 'chat/program/log'), 'utf8').includes('turn/completed'))
  first.leave()
  const second = make(first.session)
  assert.equal(second.resume(), true)
  assert.equal(second.state().is, 'working')
  await now(second, 'idle')
  assert.deepEqual(shown(second), ['pause', 'hello', 'Hello'])
})

test('a message that joined the work ends with it', async () => {
  const chat = make()
  await chat.send('long')
  await chat.send('more')
  await until(() => shown(chat).includes('Also more'))
  chat.stop()
  await now(chat, 'idle')
  assert.deepEqual(shown(chat), ['long', 'more', 'Bash stopped', 'Also more', 'Stopped.'])
})

test('a command can go on after the answer, and keeps the program until it is done', async () => {
  const chat = make({ rest: 60 })
  await chat.send('background')
  await now(chat, 'background')
  await now(chat, 'idle')
  assert.deepEqual(chat.items.at(-1), {
    ...{
      id: 'call-sleep 1',
      kind: 'tool',
      tool: 'Bash',
      about: 'sleep 1',
      input: { command: "/bin/bash -lc 'sleep 1'" },
    },
    ...{ state: 'done', result: 'awake' },
  })
  await until(() => !chat.isRunning)
  await chat.send('server')
  await now(chat, 'background')
  chat.stop()
  await until(() => !chat.isRunning)
  assert.deepEqual(shown(chat).slice(-2), ['Bash stopped', 'Stopped.'])
})

test('what went wrong is said, and the next message can go better', async () => {
  const chat = make()
  assert.equal(await ask(chat, 'broken'), 'No more tokens')
  await chat.send('crash')
  await until(() => !chat.isRunning)
  assert.equal(shown(chat).at(-1), 'Codex ended before it was done (3).\nout of memory')
  const lost = path.join(home, 'codex-lost')
  fs.writeFileSync(lost, '')
  chat.setModel('small')
  const before = chat.items.length
  await assert.rejects(chat.send('hello'), /no rollout found/) // the page keeps the message
  await until(() => !chat.isRunning)
  assert.deepEqual([chat.items.length, chat.state().is, chat.state().model], [before, 'idle', 'small'])
  fs.rmSync(lost)
  assert.equal((await told(chat)).at(-1).model, 'small')
})

test('a program whose session was still being opened when Agent Hub ended is not used', async () => {
  const slow = path.join(home, 'codex-slow')
  fs.writeFileSync(slow, '')
  const first = make()
  first.send('hello').catch(() => {}) // the page gets no answer, and keeps the message
  await until(() => first.isRunning)
  assert.match(fs.readFileSync(path.join(home, 'chat/program/sent'), 'utf8'), /thread\/resume/)
  first.leave()
  const second = make(first.session)
  assert.equal(second.resume(), true)
  await until(() => !second.isRunning)
  fs.rmSync(slow)
  assert.equal(await ask(second, 'hello'), 'Hello')
  assert.deepEqual(shown(second), ['hello', 'Hello'])
})

test('after a restart of Agent Hub, the chat shows the same and waits for the same answer', async () => {
  const first = make({ name: null })
  await first.load()
  await ask(first, 'hello')
  first.setModel('small')
  await ask(first, 'hello')
  first.setModel('astra') // not sent yet
  await first.send('write')
  first.setModel('small')
  await now(first, 'waiting')
  const before = first.items.map(({ id: _, ...item }) => item)
  first.leave()
  // The log of Codex has these turns as well.
  turns(turn('old', [you('before'), text('I know')]))
  const second = make(first.session)
  assert.equal(second.resume(), true)
  await second.load()
  assert.deepEqual(
    second.items.slice(2).map(({ id: _, ...item }) => item),
    before,
  )
  assert.deepEqual(shown(second).slice(0, 2), ['before', 'I know'])
  assert.deepEqual([second.state().is, second.state().model], ['waiting', 'small'])
  await second.answer(open(second).id, { allow: true })
  await now(second, 'idle')
  assert.match(shown(second).at(-1)!, /accept/)
  second.leave()
  assert.ok(!fs.existsSync(path.join(home, 'chat/program')))
})

test('earlier messages are shown in order, and no model is asked for them', async () => {
  const context = '# Context from my IDE setup:\n\n## Open tabs:\n- a.txt\n\n## My request for Codex:\nMake tea\n'
  const code = { exitCode: 1, aggregatedOutput: 'no pot', status: 'failed' }
  turns(
    turn('t3', [you('more'), shell({ id: 'item-4', status: 'inProgress' })], { status: 'interrupted' }),
    turn('t2', [you('again')], { status: 'failed', error: { message: 'No more tokens' } }),
    turn('t1', [you(context), { type: 'reasoning', id: 'r', summary: [] }, shell(code), text('Done')]),
  )
  const chat = make()
  assert.equal(chat.state().isUntouched, true)
  await chat.load()
  assert.deepEqual(shown(chat), [
    ...['Make tea', 'Bash failed', 'Done', 'again', 'No more tokens', 'more', 'Bash stopped'],
  ])
  assert.equal(new Set(chat.items.map(({ id }) => id)).size, 7) // the names of steps come again in each turn
  assert.equal(chat.isRunning, false)
  fs.rmSync(path.join(home, 'codex-turns.json'))
  const gone = make()
  await gone.load()
  assert.match(shown(gone)[0], /could not be read: no rollout found/)
})

test('what another program does is shown, and our own program reads the session again', async t => {
  const clock = Date.now()
  let later = 0
  t.mock.method(Date, 'now', () => clock + later)
  turns(turn('t1', [you('before')]))
  const chat = make()
  await chat.load()
  await chat.follow()
  const reads = () => fs.readFileSync(path.join(home, 'codex-reads'), 'utf8').length
  assert.equal(reads(), 1) // nothing is new
  await ask(chat, 'hello')
  const own = [...shown(chat)]
  const isOwn = `turn-${(JSON.parse(fs.readFileSync(path.join(home, 'chat/program/process.json'), 'utf8')) as { pid: number }).pid}-1`
  const write = (...all: object[]) => {
    turns(...all.reverse())
    fs.utimesSync(log, new Date(), new Date(clock + later + 1000))
  }
  write(turn('t1', [you('before')]), turn(isOwn, [you('hello'), text('Hello')]))
  await chat.follow()
  assert.equal(reads(), 1) // not at once again, because each look starts Codex
  later = 10_000
  await chat.follow()
  assert.equal(reads(), 2)
  assert.deepEqual(shown(chat), own)
  assert.equal(chat.isRunning, true)
  later = 20_000
  const other = spawn('sleep', ['60'], { stdio: ['ignore', fs.openSync(log, 'r'), 'ignore'] })
  const before = [turn('t1', [you('before')]), turn(isOwn, [you('hello')])]
  write(...before, turn('t2', [you('from the terminal'), shell({ status: 'inProgress' })], { status: 'inProgress' }))
  await until(() => programsWithFile(log, path.join(home, 'chat/program')).length > 0)
  await Promise.all([chat.follow(), chat.follow()]) // for two windows
  assert.deepEqual(shown(chat), [...own, 'from the terminal', 'Bash running'])
  await until(() => !chat.isRunning)
  assert.equal(chat.state().is, 'idle') // what is at work there is not ours
  later = 30_000
  write(...before, turn('t2', [you('from the terminal'), shell({})]))
  await chat.follow()
  assert.deepEqual(shown(chat), [...own, 'from the terminal', 'Bash done'])
  other.kill()
})

test('the pictures of a step and of a message are named', () => {
  const show = (step: object) => {
    const { pictures, result, text } = itemOf({ id: 'x', ...step }, '/tea') as Record<string, unknown>
    return [pictures, result ?? text]
  }
  assert.deepEqual(show({ type: 'imageView', path: '/tea/a.png' }), [['/tea/a.png'], undefined])
  assert.deepEqual(show({ type: 'imageGeneration', savedPath: '/tea/b.png' }), [['/tea/b.png'], undefined])
  assert.deepEqual(show({ type: 'imageGeneration', status: 'inProgress' }), [undefined, undefined])
  const content = [
    { type: 'text', text: 'Look' },
    { type: 'image', mimeType: 'image/png', data: 'dGVh' },
  ]
  const call = { type: 'mcpToolCall', server: 'milk', tool: 'buy', arguments: {}, result: { content } }
  const [pictures, result] = show(call) as [string[], string]
  assert.deepEqual([fs.readFileSync(pictures[0], 'utf8'), result], ['tea', 'Look'])
  const [, why] = show({ ...call, error: { message: 'x'.repeat(50_000) } }) as string[]
  assert.match(why, /x\n… 30000 more characters$/)
  const sent = [
    { type: 'text', text: 'And' },
    { type: 'localImage', path: '/tmp/c.png' },
    { type: 'mention', path: 'd.ts' },
  ]
  assert.deepEqual(show({ type: 'userMessage', content: sent }), [['/tmp/c.png'], 'And\n[d.ts]'])
})

test('each kind of step says what it does', () => {
  const show = (step: object) => {
    const item = itemOf({ id: 'x', ...step }, '/tea')
    return item && ('tool' in item ? [item.tool, item.about, (item as { state: string }).state] : item.kind)
  }
  const call = { type: 'mcpToolCall', server: 'milk', tool: 'buy', arguments: { query: 'oat' }, status: 'completed' }
  assert.deepEqual(show(call), ['milk: buy', 'oat', 'done'])
  assert.deepEqual(show({ ...call, error: { message: 'none left' } }), ['milk: buy', 'oat', 'failed'])
  assert.deepEqual(show({ type: 'dynamicToolCall', tool: 'look', arguments: null, success: false }), [
    'look',
    '',
    'failed',
  ])
  const agent = { type: 'collabAgentToolCall', tool: 'spawnAgent', prompt: 'Find tea\nin the kitchen', model: null }
  assert.deepEqual(show(agent), ['Sub-agent', 'Find tea', 'done'])
  assert.deepEqual(show({ type: 'webSearch', query: 'tea' }), ['Web search', 'tea', 'done'])
  assert.deepEqual(show({ type: 'imageView', path: '/tea/a.png' }), ['Look at a picture', 'a.png', 'done'])
  assert.deepEqual(show({ type: 'imageGeneration', savedPath: '/tea/b.png' }), ['Make a picture', 'b.png', 'done'])
  assert.equal(show({ type: 'contextCompaction' }), 'note')
  assert.equal(show({ type: 'plan', text: 'First tea' }), 'text')
  assert.equal(show({ type: 'something new' }), null)
})
