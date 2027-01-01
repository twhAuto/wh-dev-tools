'use strict'
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const os = require('node:os')
const path = require('node:path')
const { afterEach, beforeEach, test } = require('node:test')

const { Chat, environment, limited, ours, readModels } = require('../lib/chat')

const MODELS = [{ value: 'default', name: 'Default', about: 'Small 2' }, { value: 'small', name: 'Small', about: '' }]
let chats, started
const make = (options = {}) => {
  const start = (program, args, more) => {
    started.push({ program, args })
    return spawn(process.execPath, [path.join(__dirname, 'fake-claude.js'), ...args], more)
  }
  const chat = new Chat({ folder: os.tmpdir(), start, ...options })
  chats.push(chat)
  return chat
}
const until = (chat, is, count = 1) =>
  new Promise(resolve => {
    const look = () => chat.state().is === is && --count === 0 && (chat.off('state', look), resolve())
    chat.on('state', look)
  })
const ask = async (chat, text) => {
  const idle = until(chat, 'idle')
  chat.send(text)
  await idle
  return chat.items.list.at(-1)
}
const open = chat => chat.items.list.find(item => item.isOpen)
const last = chat => JSON.parse(chat.items.list.findLast(item => item.kind === 'text').text)

beforeEach(() => ([chats, started] = [[], []]))
afterEach(() => chats.forEach(chat => chat.close()))

test('an answer streams in and is shown once', async () => {
  const chat = make()
  const seen = []
  chat.on('item', item => item.kind === 'text' && seen.push(item.text))
  await ask(chat, 'hello')
  assert.deepEqual(seen, ['Hel', 'Hello', 'Hello'])
  assert.deepEqual(chat.items.list.map(({ kind, text }) => [kind, text]), [['you', 'hello'], ['text', 'Hello']])
  assert.equal(chat.session, '11111111-2222-4333-8444-555555555555')
  assert.deepEqual(chat.state(), { name: 'hello', folder: os.tmpdir(), mode: 'manual', model: null, models: MODELS, is: 'idle' })
})

test('the program starts with the first message, in the chosen mode, and never without questions', async () => {
  const chat = make({ rules: 'Be kind', mode: 'plan', model: 'small', claude: '/bin/claude' })
  assert.equal(started.length, 0)
  await ask(chat, 'hello')
  await ask(chat, 'hello')
  assert.equal(started.length, 1)
  assert.ok(ours.size > 0)
  const { program, args } = started[0]
  assert.equal(program, '/bin/claude')
  for (const [name, value] of [['--permission-mode', 'plan'], ['--permission-prompt-tool', 'stdio'], ['--model', 'small'], ['--append-system-prompt', 'Be kind']]) {
    assert.equal(args[args.indexOf(name) + 1], value)
  }
  assert.ok(!args.includes('--resume'))
  assert.ok(!args.some(arg => /dangerous|bypass/i.test(arg)))
})

test('the models are known before the first message, without hooks, servers or a session', async () => {
  let program, options
  const read = (script, more) => readModels({
    claude: '/bin/claude', folder: os.tmpdir(), limits: { memory: 4, cores: 2 }, ...more,
    start: (_, args, settings) => {
      options = args.slice(args.indexOf('--') + 1)
      return (program = spawn(process.execPath, script ?? [path.join(__dirname, 'fake-claude.js')], settings))
    },
  })
  assert.deepEqual(await read(), MODELS)
  for (const option of ['/bin/claude', '--no-session-persistence', '--strict-mcp-config', '{"disableAllHooks":true}']) {
    assert.ok(options.includes(option), option)
  }
  assert.equal(options[options.indexOf('--setting-sources') + 1], 'user')
  await new Promise(resolve => (program.exitCode === null ? program.on('close', resolve) : resolve())) // it does not stay
  await assert.rejects(read(['-e', '']), /did not name its models/)
  await assert.rejects(read(['-e', 'setTimeout(() => {}, 15_000)'], { patience: 100 }), /did not name its models/)
  await assert.rejects(readModels({ claude: 'x', limits: {}, start: () => spawn('/no/such/program') }), /ENOENT/)
})

test('a chat shows the models that it is offered until its own program names them', async () => {
  const chat = make()
  chat.offer([{ value: 'old', name: 'Old', about: '' }])
  assert.equal(chat.state().models[0].value, 'old')
  await ask(chat, 'hello')
  chat.offer([{ value: 'old', name: 'Old', about: '' }])
  assert.deepEqual(chat.state().models, MODELS)
})

test('"default" is no model of its own', async () => {
  const chat = make({ model: 'default' })
  await ask(chat, 'hello')
  assert.ok(!started[0].args.includes('--model'))
})

test('a chat goes on with its session after the program has ended', async () => {
  const chat = make({ session: 'earlier', items: [{ id: 'old', kind: 'you', text: 'before' }] })
  await ask(chat, 'hello')
  chat.close()
  await ask(chat, 'hello')
  assert.deepEqual(started.map(({ args }) => args[args.indexOf('--resume') + 1]), ['earlier', 'earlier'])
  assert.equal(chat.items.list.length, 5)
  assert.ok(!chat.items.list.some(item => item.isError))
})

test('a command in the background keeps the chat busy until Claude has said what came of it', async () => {
  const chat = make()
  const states = []
  chat.on('state', () => states.at(-1) !== chat.state().is && states.push(chat.state().is))
  await ask(chat, 'background')
  assert.deepEqual(states, ['working', 'background', 'working', 'idle'])
  const overlap = make({ patience: 150 })
  const seen = []
  overlap.on('state', () => seen.at(-1) !== overlap.state().is && seen.push(overlap.state().is))
  assert.equal((await ask(overlap, 'overlap')).text, 'It is done')
  assert.deepEqual(seen, ['working', 'background', 'working', 'idle'])
  const late = make({ patience: 400 })
  late.send('late')
  await until(late, 'background')
  await new Promise(resolve => setTimeout(resolve, 50))
  late.send('slow') // the time for the news counts from the end of this answer
  await until(late, 'background')
  await until(late, 'idle')
  assert.equal(late.items.list.at(-1).text, 'It is done')
  const quiet = make({ patience: 50 })
  await ask(quiet, 'quiet') // here Claude says nothing
  assert.equal(quiet.state().is, 'idle')
  const ended = ask(chat, 'server')
  await until(chat, 'background')
  chat.send('background')
  await new Promise(resolve => chat.on('item', item => item.text === 'It is done' && !item.isLive && resolve()))
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(chat.state().is, 'background') // the server still runs
  chat.stop()
  assert.equal((await ended).text, 'Stopped.')
  assert.equal(chat.isRunning, false)
})

test('the program ends when nothing happens, but not while a command runs in the background', async () => {
  const chat = make({ rest: 50 })
  chat.send('background')
  await until(chat, 'background')
  await new Promise(resolve => setTimeout(resolve, 120))
  assert.equal(chat.items.list.length, 1)
  assert.ok(chat.isRunning)
  await until(chat, 'idle', 2) // the news of the command, and the end
  assert.equal(chat.items.list.at(-1).text, 'It is done')
  assert.ok(!chat.isRunning)
  await ask(chat, 'hello')
  assert.equal(started.length, 2)
})

test('a file is only written after yes', async () => {
  const chat = make()
  const waiting = until(chat, 'waiting')
  chat.send('write')
  await waiting
  const asked = open(chat)
  assert.deepEqual([asked.kind, asked.tool, asked.about, asked.input.content], ['ask', 'Write', 'a.txt', 'hi'])
  const idle = until(chat, 'idle')
  chat.answer(asked.id, { allow: true })
  chat.answer(asked.id, { allow: false }) // a second press changes nothing
  await idle
  assert.equal(chat.items.get(asked.id).answer.allow, true)
  assert.deepEqual(last(chat), { subtype: 'success', request_id: 'q1', response: { behavior: 'allow', updatedInput: { file_path: 'a.txt', content: 'hi' } } })
  const tool = chat.items.get('tool-1')
  assert.deepEqual([tool.state, tool.result], ['done', 'written'])
  assert.equal(chat.state().mode, 'manual')
})

test('a no goes back with its reason', async () => {
  for (const [message, expected] of [['Use b.txt', /^Use b\.txt$/], ['', /does not want this/]]) {
    const chat = make()
    const waiting = until(chat, 'waiting')
    chat.send('write')
    await waiting
    const idle = until(chat, 'idle')
    chat.answer(open(chat).id, { allow: false, message })
    await idle
    assert.equal(last(chat).response.behavior, 'deny')
    assert.match(last(chat).response.message, expected)
    assert.equal(chat.items.get('tool-1').state, 'failed')
  }
})

test('"for this chat" is never written to the settings of a project', async () => {
  const chat = make()
  const waiting = until(chat, 'waiting')
  chat.send('write')
  await waiting
  const idle = until(chat, 'idle')
  chat.answer(open(chat).id, { allow: true, always: true })
  await idle
  assert.deepEqual(last(chat).response.updatedPermissions, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }])
  assert.equal(chat.state().mode, 'acceptEdits')
  chat.close()
  assert.equal(chat.state().mode, 'manual')
  await ask(chat, 'hello')
  assert.equal(started[1].args[started[1].args.indexOf('--permission-mode') + 1], 'manual')
})

test('a question gets the chosen answers, and a plan is a question of its own kind', async () => {
  const chat = make()
  const waiting = until(chat, 'waiting')
  chat.send('question')
  await waiting
  assert.equal(open(chat).kind, 'question')
  const idle = until(chat, 'idle')
  chat.answer(open(chat).id, { allow: true, answers: { 'Tea?': 'Yes' } })
  await idle
  assert.deepEqual(last(chat).response.updatedInput.answers, { 'Tea?': 'Yes' })
  chat.send('plan')
  await until(chat, 'waiting')
  assert.equal(open(chat).kind, 'plan')
})

test('stop ends the work and takes back open questions', async () => {
  const chat = make()
  const waiting = until(chat, 'waiting')
  chat.send('write')
  await waiting
  const idle = until(chat, 'idle')
  chat.stop()
  await idle
  assert.equal(open(chat), undefined)
  assert.deepEqual([chat.items.list.at(-1).text, chat.items.list.at(-1).isError], ['Stopped.', undefined])
  chat.stop() // nothing is running
  assert.equal((await ask(chat, 'broken')).text, 'No more tokens')
})

test('a program that dies says why, and nothing stays open', async () => {
  const chat = make()
  chat.send('long')
  await new Promise(resolve => chat.on('item', item => item.kind === 'tool' && resolve()))
  const note = await ask(chat, 'crash')
  assert.ok(note.isError)
  assert.match(note.text, /\(3\)[^]*out of memory/)
  assert.equal(chat.items.get('tool-2').state, 'stopped')
  assert.equal((await ask(chat, 'hello')).text, 'Hello')
})

test('a program that cannot start says why', async () => {
  const chat = make({ start: () => spawn('/no/such/program', { stdio: 'pipe' }) })
  assert.match((await ask(chat, 'hello')).text, /ENOENT/)
  const short = make({ start: (_, __, more) => spawn(process.execPath, ['-e', ''], more) })
  assert.match((await ask(short, 'x'.repeat(1_000_000))).text, /ended before it was done/) // more than it reads
})

test('what helpers say and what is unknown is left out', async () => {
  const chat = make()
  await ask(chat, 'helper')
  await ask(chat, 'noise')
  assert.deepEqual(chat.items.list.filter(item => item.kind === 'text').map(item => item.text), ['mine', 'ok'])
  await ask(chat, 'other')
  assert.equal(last(chat).subtype, 'error')
})

test('mode and model change at once in a running chat', async () => {
  const chat = make()
  chat.setMode('plan')
  chat.setModel('small')
  assert.equal(started.length, 0)
  await ask(chat, 'hello')
  assert.equal(chat.state().mode, 'plan')
  const shows = (mode, model) => new Promise(resolve => {
    const look = () => chat.state().mode === mode && chat.state().model === model && (chat.off('state', look), resolve())
    chat.on('state', look)
  })
  for (const [mode, model] of [['acceptEdits', null], ['manual', 'small']]) {
    const shown = shows(mode, model)
    chat.setMode(mode)
    chat.setModel(model)
    await shown
  }
  assert.equal(started.length, 1)
  chat.close()
  await ask(chat, 'hello')
  assert.equal(started[1].args[started[1].args.indexOf('--permission-mode') + 1], 'manual')
})

test('a mode or model that the program refuses is not shown as chosen', async () => {
  const chat = make()
  await ask(chat, 'hello')
  for (const choose of [() => chat.setMode('auto'), () => chat.setModel('gone')]) {
    const told = new Promise(resolve => chat.once('state', resolve))
    choose()
    assert.deepEqual([chat.state().mode, chat.state().model], ['manual', null])
    await told
    assert.deepEqual([chat.state().mode, chat.state().model], ['manual', null])
    assert.equal(chat.items.list.at(-1).text, 'Not possible')
  }
})

test('the limits hold for the program and everything it starts', () => {
  const command = limited(['claude', '-p'], { memory: 4, cores: 2 })
  assert.equal(command[0], 'systemd-run')
  for (const part of ['--scope', '--slice=agenthub.slice', '--property=MemoryMax=4G', '--property=MemorySwapMax=0', '--property=CPUQuota=200%']) {
    assert.ok(command.includes(part), part)
  }
  assert.deepEqual(command.slice(-3), ['--', 'claude', '-p'])
})

test('the program does not inherit what belongs to VS Code or another Claude session', async () => {
  process.env.CLAUDE_CODE_TEST = '1'
  assert.doesNotMatch((await ask(make(), 'environment')).text, /CLAUDE_CODE_TEST/)
  const kept = environment({ PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', ELECTRON_RUN_AS_NODE: '1', VSCODE_PID: '1', CLAUDE_CONFIG_DIR: '/c' })
  assert.deepEqual(kept, { PATH: '/bin', CLAUDE_CONFIG_DIR: '/c' })
})
