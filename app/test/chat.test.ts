import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'

import { ours } from '../../extension/lib/chat.js'
import type { Chat, Session } from '../server/chat.ts'
import { ClaudeChat } from '../server/claude.ts'
import type { ChatState, Is, Item } from '../shared/types.ts'
import { CLAUDE, FAKE, makeHome, removeHome, until } from './world.ts'

const MODELS = [
  { value: 'default', name: 'Default', about: 'Small 2' },
  { value: 'small', name: 'Small', about: '' },
]
type More = Partial<Omit<Session, 'claude'>> & { rest?: number; patience?: number; claude?: string[]; number?: number }

let home: string
let project: string
let chats: Chat[]
let told: Map<Chat, ChatState>

beforeEach(() => {
  ;({ home, project } = makeHome())
  chats = []
  told = new Map()
})
afterEach(() => {
  const last = chats.map(chat => [told.get(chat), chat.state()])
  chats.forEach(chat => chat.leave())
  removeHome(home)
  for (const [heard, is] of last) {
    assert.deepEqual(heard ?? is, is, 'a window shows what the chat is')
  }
})

const make = ({ rest, patience, claude = [process.execPath, FAKE], number = chats.length, ...more }: More = {}) => {
  const session: Session = {
    ...{ id: `chat-${number}`, agent: 'claude', claude: null, thread: null, name: null, folder: project, project },
    ...{ mode: 'manual', model: null, from: null, before: null, isAssistant: false, last: 0, ...more },
  }
  const chat = new ClaudeChat({
    ...{ session, home: path.join(home, `chat-${number}`), rules: () => 'Be kind', command: async () => claude },
    ...{ limits: null, folders: () => [], rest, patience },
  })
  chats.push(chat)
  chat.on('state', () => told.set(chat, chat.state()))
  return chat
}

/** What the chat was, each time that it changed. */
const statesOf = (chat: Chat) => {
  const states: Is[] = []
  let before = chat.state().is
  chat.on('state', () => {
    const { is } = chat.state()
    if (is !== before) {
      states.push(is)
      before = is
    }
  })
  return states
}
const now = (chat: Chat, is: Is) => until(() => chat.state().is === is, `${is}, but it is ${chat.state().is}`)
const ask = async (chat: Chat, text: string) => {
  await chat.send(text)
  await now(chat, 'idle')
  return chat.items.at(-1) as Extract<Item, { text: string }>
}
type Asked = Extract<Item, { request: string }>
const open = (chat: Chat) => chat.items.find((item): item is Asked => 'isOpen' in item && item.isOpen)!
const tool = (chat: Chat, id: string) => chat.items.find(item => item.id === id) as Extract<Item, { kind: 'tool' }>
const texts = (chat: Chat) => chat.items.flatMap(item => (item.kind === 'text' ? [item.text] : []))
const last = (chat: Chat) => JSON.parse(texts(chat).at(-1)!)
/** What the program of the chat was started with. */
const options = async (chat: Chat): Promise<string[]> => {
  await ask(chat, 'arguments')
  return last(chat)
}
const after = (list: string[], name: string) => list[list.indexOf(name) + 1]

test('an answer streams in and is shown once', async () => {
  const chat = make()
  const seen: string[] = []
  chat.on('item', item => item.kind === 'text' && seen.push(item.text))
  await ask(chat, 'hello')
  assert.deepEqual(seen, ['Hel', 'Hello', 'Hello'])
  assert.deepEqual(
    chat.items.map(item => [item.kind, 'text' in item && item.text]),
    [
      ['you', 'hello'],
      ['text', 'Hello'],
    ],
  )
  assert.equal(chat.session.claude, CLAUDE)
  assert.deepEqual(chat.state(), {
    ...{
      kind: 'chat',
      ...{ agent: 'claude', from: null, goesOn: null, isCopy: false, isUntouched: false },
      is: 'idle',
      name: 'hello',
      folder: project,
      mode: 'manual',
      model: null,
      models: MODELS,
    },
  })
})

test('the program starts with the first message, in the chosen mode, and never without questions', async () => {
  const chat = make({ mode: 'plan', model: 'small' })
  assert.equal(chat.isRunning, false)
  const given = await options(chat)
  assert.ok([...ours].length > 0)
  const expected = { '--permission-mode': 'plan', '--permission-prompt-tool': 'stdio', '--model': 'small' }
  for (const [name, value] of Object.entries({ ...expected, '--append-system-prompt': 'Be kind' })) {
    assert.equal(after(given, name), value)
  }
  assert.ok(!given.includes('--resume'))
  assert.ok(!given.some(one => /dangerous|bypass/i.test(one)))
})

test('the agent may use only its own folder without asking', async () => {
  const chat = make()
  const given = await options(chat)
  const own = path.join(chat.home, 'files')
  assert.equal(after(given, '--add-dir'), own)
  assert.deepEqual(given.slice(given.indexOf('--allowedTools') + 1).slice(0, 2), [
    `Edit(/${own}/**)`,
    '--append-system-prompt',
  ])
  assert.ok(fs.statSync(own).isDirectory())
})

test('"default" is no model of its own, and earlier models are shown until the program names them', async () => {
  const chat = make({ model: 'default' })
  chat.offer([{ value: 'old', name: 'Old', about: '' }])
  assert.equal(chat.state().models[0].value, 'old')
  assert.ok(!(await options(chat)).includes('--model'))
  chat.offer([{ value: 'old', name: 'Old', about: '' }])
  assert.deepEqual(chat.state().models, MODELS)
})

const EARLIER = '22222222-2222-4333-8444-555555555555'
/** An earlier session in the logs of Claude Code, in which one thing was said. */
const earlier = (text: string) => {
  const folder = path.join(home, '.claude/projects/tea')
  fs.mkdirSync(folder, { recursive: true })
  const file = path.join(folder, `${EARLIER}.jsonl`)
  fs.writeFileSync(file, `${JSON.stringify({ type: 'user', timestamp: '2027-01-01', message: { content: text } })}\n`)
  return file
}

test('a chat goes on with its session after the program has ended', async () => {
  earlier('before')
  const chat = make({ name: 'Earlier' })
  chat.session.claude = EARLIER
  await chat.load()
  const first = await options(chat)
  assert.equal(after(first, '--resume'), EARLIER)
  assert.ok(!first.includes('--fork-session'))
  chat.close()
  assert.equal(after(await options(chat), '--resume'), EARLIER) // sent while the old program was still ending
  assert.equal((chat.items[0] as { text: string }).text, 'before')
  assert.equal(chat.items.length, 5)
  assert.ok(!chat.items.some(item => 'isError' in item))
  assert.equal(chat.session.name, 'Earlier')
})

test('a copy of a session knows what was said, and leaves the session alone', async () => {
  const log = earlier('before')
  const before = { agent: 'claude' as const, id: EARLIER, name: 'Earlier', folder: project, log }
  const chat = make({ before })
  await chat.load()
  assert.deepEqual([chat.state().goesOn, chat.state().isCopy], ['claude', true])
  fs.appendFileSync(log, fs.readFileSync(log)) // the owner goes on with the first one somewhere else
  await chat.follow()
  assert.equal(chat.items.length, 1)
  const first = await options(chat)
  assert.deepEqual([after(first, '--resume'), first.includes('--fork-session')], [EARLIER, true])
  chat.session.claude = CLAUDE // the real one names the copy; this stand-in keeps the name that it was given
  chat.close()
  const second = await options(chat)
  assert.deepEqual([after(second, '--resume'), second.includes('--fork-session')], [CLAUDE, false])
})

test('what another program does in the session is shown, and what our own did only once', async () => {
  const folder = path.join(home, '.claude/projects/tea')
  const log = path.join(folder, `${CLAUDE}.jsonl`)
  fs.mkdirSync(folder, { recursive: true })
  const line = (type: string, content: unknown, time = Date.now(), more = {}) =>
    `${JSON.stringify({ type, timestamp: new Date(time).toISOString(), message: { id: `m-${time}`, content }, ...more })}\n`
  const shown = (chat: Chat) =>
    chat.items.map(item => ('text' in item ? item.text : 'state' in item ? item.state : item.kind))
  fs.writeFileSync(log, line('user', 'before'))
  const chat = make()
  await chat.follow() // it has no session yet
  assert.equal(chat.items.length, 0)
  chat.session.claude = CLAUDE
  await chat.follow()
  await chat.follow()
  assert.deepEqual(shown(chat), ['before'])
  const heard: Item[] = []
  chat.on('item', item => heard.push(item))
  const tool = line('assistant', [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }])
  fs.appendFileSync(log, tool.slice(0, 50)) // it is still being written
  await chat.follow()
  assert.equal(heard.length, 0)
  fs.appendFileSync(log, tool.slice(50))
  await Promise.all([chat.follow(), chat.follow()]) // for two windows
  assert.deepEqual(shown(chat), ['before', 'running'])
  const result = [{ type: 'tool_result', tool_use_id: 't', content: 'pot' }]
  fs.appendFileSync(log, line('user', result, Date.now(), { toolUseResult: 'pot' }))
  await chat.follow()
  assert.deepEqual(shown(chat), ['before', 'done'])
  // Our own program goes on, and writes the same to the log.
  await chat.send('write')
  await until(() => chat.state().is === 'waiting')
  fs.appendFileSync(log, line('user', 'write'))
  await chat.follow()
  const ask = chat.items.find(item => item.kind === 'ask')
  await chat.answer(ask?.id ?? '', { allow: true })
  await until(() => chat.state().is === 'idle')
  const own = shown(chat)
  await chat.follow()
  assert.deepEqual(shown(chat), own)
  // It still runs, and the owner goes on in VS Code.
  assert.equal(chat.isRunning, true)
  fs.appendFileSync(log, line('user', 'after', Date.now() + 5))
  await chat.follow()
  assert.deepEqual(shown(chat), [...own, 'after'])
  await until(() => !chat.isRunning) // it does not know of that, and the next one reads the whole session
})

for (const isRestarted of [false, true]) {
  const when = isRestarted ? ', also when Agent Hub is started again' : ''
  test(`what VS Code says while our own program is at work is shown afterwards${when}`, async () => {
    const folder = path.join(home, '.claude/projects/tea')
    fs.mkdirSync(folder, { recursive: true })
    const log = path.join(folder, `${CLAUDE}.jsonl`)
    const say = (content: string, entrypoint: string, time = Date.now()) => {
      const entry = { type: 'user', entrypoint, timestamp: new Date(time).toISOString(), message: { content } }
      fs.appendFileSync(log, `${JSON.stringify(entry)}\n`)
    }
    const first = make({ number: 0 })
    say('of the session that this one copies', 'claude-vscode', Date.now() - 1000)
    await first.send('write')
    await now(first, 'waiting')
    say('write', 'sdk-cli')
    say('from VS Code', 'claude-vscode')
    let chat = first
    if (isRestarted) {
      first.leave()
      chat = make({ number: 0, ...{ claude: undefined } })
      chat.session.claude = CLAUDE
      chat.resume()
      await chat.load(fs.statSync(path.join(chat.home, 'program/process.json')).mtimeMs)
    }
    say('x'.repeat(5 * 1024 * 1024), 'sdk-cli') // so much can come until it is done
    await chat.answer(open(chat).id, { allow: true })
    await now(chat, 'idle')
    await chat.follow()
    const said = chat.items.flatMap(item => (item.kind === 'you' ? [item.text] : []))
    const before = isRestarted ? ['of the session that this one copies'] : []
    assert.deepEqual(said, [...before, 'write', 'from VS Code'])
    await until(() => !chat.isRunning) // the next program reads the whole session
  })
}

test('a message of pictures alone has no empty words, and the session gets a name', async () => {
  const chat = make()
  await chat.send('', ['data:image/png;base64,AAAA', 'data:image/jpeg;base64,BBBB'])
  const sent = fs
    .readFileSync(path.join(chat.home, 'program/sent'), 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
  const source = (media_type: string, data: string) => ({ type: 'image', source: { type: 'base64', media_type, data } })
  const message = { role: 'user', content: [source('image/png', 'AAAA'), source('image/jpeg', 'BBBB')] }
  assert.deepEqual(sent.at(-1).message, { type: 'user', message, uuid: sent.at(-1).message.uuid })
  assert.equal(chat.session.name, 'Picture')
  await until(() => chat.state().is === 'idle')
})

test('a command in the background keeps the chat busy until Claude has said what came of it', async () => {
  const chat = make()
  const states = statesOf(chat)
  await chat.send('background')
  await until(() => states.length === 4)
  assert.deepEqual(states, ['working', 'background', 'working', 'idle'])
  const overlap = make({ patience: 150 })
  const seen = statesOf(overlap)
  await overlap.send('overlap')
  await until(() => seen.length === 4)
  assert.deepEqual(seen, ['working', 'background', 'working', 'idle'])
  assert.deepEqual(texts(overlap), ['First this', 'It is done'])
  const quiet = make({ patience: 50 })
  await ask(quiet, 'quiet') // here Claude says nothing
})

test('a command that Claude waited for leaves nothing behind', async () => {
  const chat = make()
  const states = statesOf(chat)
  await ask(chat, 'foreground')
  assert.deepEqual(states, ['working', 'idle'])
  assert.deepEqual([chat.isOver('t6'), chat.isOver('t7')], [true, false])
})

test('stop also ends what still runs in the background', async () => {
  const chat = make()
  await chat.send('server')
  await now(chat, 'background')
  chat.stop()
  await now(chat, 'idle')
  assert.equal((chat.items.at(-1) as { text: string }).text, 'Stopped.')
  assert.equal(chat.isRunning, false)
})

test('the program ends when nothing happens, but not while a command runs in the background', async () => {
  const chat = make({ rest: 50 })
  await chat.send('background')
  await now(chat, 'background')
  await wait(100)
  assert.ok(chat.isRunning)
  await until(() => !chat.isRunning)
  assert.deepEqual(texts(chat), ['It is done'])
  assert.ok(!fs.existsSync(path.join(chat.home, 'program'))) // Claude Code has it in its own log
  await ask(chat, 'hello')
})

test('a file is only written after yes', async () => {
  const chat = make()
  await chat.send('write')
  await now(chat, 'waiting')
  const asked = open(chat)
  assert.deepEqual([asked.kind, asked.tool, asked.about, asked.input.content], ['ask', 'Write', 'a.txt', 'hi'])
  await Promise.all([chat.answer(asked.id, { allow: true }), chat.answer(asked.id, { allow: false })]) // the second changes nothing
  await now(chat, 'idle')
  assert.equal((chat.items.find(({ id }) => id === asked.id) as Asked).answer?.allow, true)
  const updatedInput = { file_path: 'a.txt', content: 'hi' }
  assert.deepEqual(last(chat), { subtype: 'success', request_id: 'q1', response: { behavior: 'allow', updatedInput } })
  assert.deepEqual([tool(chat, 'tool-1').state, tool(chat, 'tool-1').result], ['done', 'written'])
  assert.equal(chat.state().mode, 'manual')
})

test('a no goes back with its reason', async () => {
  for (const [message, expected] of [
    ['Use b.txt', /^Use b\.txt$/],
    ['', /does not want this/],
  ] as const) {
    const chat = make()
    await chat.send('write')
    await now(chat, 'waiting')
    await chat.answer(open(chat).id, { allow: false, message })
    await now(chat, 'idle')
    assert.equal(last(chat).response.behavior, 'deny')
    assert.match(last(chat).response.message, expected)
    assert.equal(tool(chat, 'tool-1').state, 'failed')
  }
})

test('"for this chat" is never written to the settings of a project, and ends with the program', async () => {
  const chat = make()
  await chat.send('write')
  await now(chat, 'waiting')
  await chat.answer(open(chat).id, { allow: true, always: true })
  await now(chat, 'idle')
  const expected = [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]
  assert.deepEqual(last(chat).response.updatedPermissions, expected)
  assert.equal(chat.state().mode, 'acceptEdits')
  chat.close()
  await until(() => !chat.isRunning)
  assert.equal(chat.state().mode, 'manual')
  assert.equal(after(await options(chat), '--permission-mode'), 'manual')
})

test('a question gets the chosen answers, and a plan is a question of its own kind', async () => {
  const chat = make()
  await chat.send('question')
  await now(chat, 'waiting')
  const { id, kind } = open(chat)
  assert.equal(kind, 'question')
  await chat.answer(id, { allow: true, answers: { 'Tea?': 'Yes' } })
  await now(chat, 'idle')
  assert.deepEqual(last(chat).response.updatedInput.answers, { 'Tea?': 'Yes' })
  assert.deepEqual((chat.items.find(item => item.id === id) as Asked).answer?.answers, { 'Tea?': 'Yes' })
  await chat.send('plan')
  await now(chat, 'waiting')
  assert.equal(open(chat).kind, 'plan')
})

test('stop ends the work and takes back open questions', async () => {
  const chat = make()
  await chat.send('write')
  await now(chat, 'waiting')
  chat.stop()
  await now(chat, 'idle')
  const note = chat.items.at(-1) as Extract<Item, { kind: 'note' }>
  assert.deepEqual([note.text, note.isError], ['Stopped.', undefined])
  chat.stop() // nothing is running
  assert.equal((await ask(chat, 'broken')).text, 'No more tokens')
})

test('a program that dies says why, and nothing stays open', async () => {
  const chat = make()
  await chat.send('long')
  await until(() => tool(chat, 'tool-2'))
  await chat.send('crash')
  await until(() => !chat.isRunning)
  const note = chat.items.at(-1) as Extract<Item, { kind: 'note' }>
  assert.ok(note.isError)
  assert.match(note.text, /\(3\)[\s\S]*out of memory/)
  assert.equal(tool(chat, 'tool-2').state, 'stopped')
  assert.equal((await ask(chat, 'hello')).text, 'Hello')
})

test('a program that cannot start says why', async () => {
  assert.match((await ask(make({ claude: ['/no/such/program'] }), 'hello')).text, /\(127\)[\s\S]*not found/)
  const gone = make({ folder: path.join(home, 'gone') })
  await assert.rejects(gone.send('hello'), /could not start/)
  assert.deepEqual(gone.items, []) // the page keeps the message
})

test('what helpers say and what is unknown is left out', async () => {
  const chat = make()
  await ask(chat, 'helper')
  await ask(chat, 'noise')
  assert.deepEqual(texts(chat), ['mine', 'ok'])
  await ask(chat, 'other')
  assert.equal(last(chat).subtype, 'error')
})

test('mode and model change at once in a running chat, and hold for the next program', async () => {
  const chat = make()
  chat.setMode('plan')
  chat.setModel('small')
  await ask(chat, 'hello')
  assert.deepEqual([chat.state().mode, chat.state().model], ['plan', 'small'])
  chat.setMode('acceptEdits')
  chat.setModel(null)
  await until(() => chat.state().mode === 'acceptEdits' && chat.state().model === null)
  chat.close()
  const given = await options(chat)
  assert.equal(after(given, '--permission-mode'), 'acceptEdits')
  assert.ok(!given.includes('--model'))
})

test('a mode or model that the program refuses is not shown as chosen', async () => {
  const chat = make()
  await ask(chat, 'hello')
  for (const choose of [() => chat.setMode('auto'), () => chat.setModel('gone')]) {
    const before = chat.items.length
    choose()
    assert.deepEqual([chat.state().mode, chat.state().model], ['manual', null])
    await until(() => chat.items.length > before)
    assert.deepEqual([chat.state().mode, chat.state().model], ['manual', null])
    assert.equal((chat.items.at(-1) as { text: string }).text, 'Not possible')
  }
})

test('the program does not inherit what belongs to VS Code or another Claude session', async () => {
  process.env.CLAUDE_CODE_TEST = '1'
  assert.doesNotMatch((await ask(make(), 'environment')).text, /CLAUDE_CODE_TEST/)
  delete process.env.CLAUDE_CODE_TEST
})

// What a restart of Agent Hub must not change: everything that the page shows.
const shown = (chat: Chat) => {
  const names = new Map<string, string>() // some get a new name each time
  const items = chat.items.map(item => ({ ...item, id: names.get(item.id) ?? `${names.set(item.id, '').size}` }))
  return JSON.parse(JSON.stringify({ items, state: chat.state(), session: chat.session }))
}

for (const scene of [
  'hello',
  'write',
  'question',
  'plan',
  'long',
  'background',
  'server',
  'broken',
  'helper',
  'other',
  'foreground',
  'picture',
]) {
  test(`after a restart, the chat looks the same: ${scene}`, async () => {
    const chat = make({ number: 0 })
    await ask(chat, 'hello')
    chat.setModel('small')
    await until(() => chat.state().model === 'small')
    await chat.send(scene)
    const busy: Record<string, Is> = {
      write: 'waiting',
      question: 'waiting',
      plan: 'waiting',
      long: 'working',
      server: 'background',
    }
    await now(chat, busy[scene] ?? 'idle')
    await until(() => scene !== 'long' || tool(chat, 'tool-2'))
    const before = shown(chat)
    const again = make({ number: 0 }) // reads the same program beside the first one
    assert.equal(again.resume(), true)
    assert.deepEqual(shown(again), before)
  })
}

test('after a restart, answers, stop and the next message reach the same program', async () => {
  const first = make({ number: 0 })
  await first.send('write')
  await now(first, 'waiting')
  first.leave()
  const second = make({ number: 0 })
  second.resume()
  await second.answer(open(second).id, { allow: true, always: true })
  await now(second, 'idle')
  assert.equal(tool(second, 'tool-1').result, 'written')
  await second.send('long')
  await until(() => tool(second, 'tool-2'))
  second.leave()
  const third = make({ number: 0 })
  third.resume()
  assert.equal(third.state().mode, 'acceptEdits')
  third.stop()
  await now(third, 'idle')
  assert.equal((third.items.at(-1) as { text: string }).text, 'Stopped.')
  assert.equal((await ask(third, 'hello')).text, 'Hello')
})

test('what Claude asked while Agent Hub was away is answered afterwards', async () => {
  const first = make({ number: 0 })
  await first.send('later') // it asks for something unknown after a moment
  first.leave()
  await until(() => fs.readFileSync(path.join(first.home, 'program/log'), 'utf8').includes('mcp_message'))
  const second = make({ number: 0 })
  second.resume()
  await now(second, 'idle')
  assert.equal(last(second).subtype, 'error')
})

test('what idled ends with Agent Hub, and what is at work goes on', async () => {
  const idle = make()
  const busy = make()
  await ask(idle, 'hello')
  await busy.send('long')
  await until(() => tool(busy, 'tool-2'))
  idle.leave()
  busy.leave()
  const [first, second] = [make({ number: 0 }), make({ number: 1 })]
  assert.equal(first.resume(), false)
  assert.equal(second.resume(), true)
  assert.equal(second.state().is, 'working')
})

// Like the real one, this takes up one message after the other, and says so a moment after the last result.
const ONE_BY_ONE = `
  const say = message => console.log(JSON.stringify(message))
  const waiting = []
  let timer = null
  const end = fields => {
    say({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: '', ...fields })
    timer = null
    next()
  }
  const next = () => {
    if (timer || waiting.length === 0) return
    timer = setTimeout(() => {
      const message = waiting.shift()
      const text = message.message.content
      if (text === 'refused') return end({ num_turns: 0 })
      say({ ...message, isReplay: true })
      timer = setTimeout(() => {
        say({ type: 'stream_event', event: { type: 'message_start', message: { id: text } } })
        say({ type: 'assistant', message: { id: text, content: [{ type: 'text', text: 'Re: ' + text }] } })
        end()
      }, text === 'long' ? 9000 : 100)
    }, 200)
  }
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const message = JSON.parse(line)
    if (message.type === 'user') waiting.push(message), next()
    if (message.request?.subtype === 'interrupt') clearTimeout(timer), end({ subtype: 'error_during_execution', is_error: true })
  })`
const oneByOne = (number = chats.length) => make({ number, claude: [process.execPath, '-e', ONE_BY_ONE, '--'] })
const isSaid = (chat: Chat, text: string) =>
  until(() => fs.readFileSync(path.join(chat.home, 'program/log'), 'utf8').includes(text))

test('the chat stays at work until every message has its answer', async () => {
  const chat = oneByOne()
  const states = statesOf(chat)
  await chat.send('one')
  await chat.send('refused') // by a hook of the owner; Claude Code does not say that it took it up
  await chat.send('two')
  await until(() => texts(chat).length === 2)
  await now(chat, 'idle')
  assert.deepEqual(states, ['working', 'idle'])
  assert.deepEqual(texts(chat), ['Re: one', 'Re: two'])
})

test('a message that waits for its turn is not lost when Agent Hub ends', async () => {
  const first = oneByOne(0)
  await first.send('one')
  await first.send('two')
  await until(() => texts(first).length === 1)
  await isSaid(first, '"result"')
  first.leave()
  const second = oneByOne(0)
  assert.equal(second.resume(), true)
  assert.equal(second.state().is, 'working')
  await now(second, 'idle')
  assert.deepEqual(texts(second), ['Re: one', 'Re: two'])
})

test('stop ends the answer, and a message that waits is next', async () => {
  const chat = oneByOne()
  const states = statesOf(chat)
  await chat.send('long')
  await chat.send('two')
  await isSaid(chat, 'isReplay')
  chat.stop()
  await until(() => texts(chat).length === 1)
  await now(chat, 'idle')
  const words = chat.items.map(item => 'text' in item && item.text)
  assert.deepEqual(words, ['long', 'two', 'Stopped.', 'Re: two'])
  assert.deepEqual(states, ['working', 'idle'])
})

test('a program that has not taken the whole next message yet is not ended', async () => {
  const script = `
    let text = ''
    let isPaused = false
    process.stdin.on('data', data => {
      text += data
      if (!isPaused && text.includes('hello')) {
        isPaused = true
        process.stdin.pause()
        console.log('{"type":"result","subtype":"success","is_error":false,"result":""}')
        setTimeout(() => process.stdin.resume(), 1000)
      }
      text.includes('the end') && require('node:fs').writeFileSync('got', '')
    })`
  const chat = make({ claude: [process.execPath, '-e', script, '--'] })
  await chat.send('hello')
  await chat.send(`${'x'.repeat(1024 * 1024)} the end`)
  await isSaid(chat, '"result"')
  chat.leave()
  await until(() => fs.existsSync(path.join(project, 'got')))
})
