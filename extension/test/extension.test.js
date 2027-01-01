'use strict'
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const Module = require('node:module')
const os = require('node:os')
const path = require('node:path')
const { after, afterEach, before, beforeEach, test } = require('node:test')

const manifest = require('../package.json')

// Stands for VS Code: keeps what the extension registers and shows.
class Emitter {
  #listeners = []
  event = listener => (this.#listeners.push(listener), { dispose() {} })
  fire = value => this.#listeners.forEach(listener => listener(value))
}
class Panel {
  active = true
  sent = []
  shown = 1
  #received = new Emitter()
  #disposed = new Emitter()
  onDidDispose = this.#disposed.event
  webview = {
    cspSource: 'https://csp', asWebviewUri: uri => uri.path, onDidReceiveMessage: this.#received.event,
    postMessage: message => void this.sent.push(structuredClone(message)),
  }
  constructor(title) {
    this.title = title
  }
  reveal = () => void this.shown++
  dispose = () => this.#disposed.fire()
  receive = message => this.#received.fire(message)
  last = type => this.sent.findLast(message => message.type === type)
}
const at = file => ({ path: file })
let commands, settings, panels, said, press, tree, view, serializer, opened
const say = async (...words) => (said.push(words[0]), typeof press === 'function' ? press() : press)
const vscode = {
  EventEmitter: Emitter,
  TreeItem: class { constructor(label, collapsibleState) { Object.assign(this, { label, collapsibleState }) } },
  ThemeIcon: class { constructor(id) { this.id = id } },
  Position: class { constructor(line) { this.line = line } },
  Range: class { constructor(start) { this.start = start } },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ViewColumn: { Active: -1, Beside: -2 },
  Uri: { joinPath: (base, ...parts) => at(path.join(base.path, ...parts)), file: at, parse: at },
  commands: { registerCommand: (name, action) => ((commands[name] = action), { dispose() {} }) },
  extensions: { getExtension: id => ({ id }) },
  env: { openExternal: uri => void opened.push(uri.path) },
  workspace: { workspaceFolders: undefined, getConfiguration: () => ({ get: name => settings[name] }) },
  window: {
    createTreeView: (id, { treeDataProvider }) => ((view = treeDataProvider), (tree = { id, onDidChangeVisibility: () => ({ dispose() {} }), dispose() {} })),
    createWebviewPanel: (type, title) => (panels.push(new Panel(title)), panels.at(-1)),
    registerWebviewPanelSerializer: (type, made) => ((serializer = made), { dispose() {} }),
    showErrorMessage: say, showInformationMessage: say, showWarningMessage: say,
    showTextDocument: (uri, { selection }) => void opened.push(`${uri.path}:${selection.start.line + 1}`),
  },
}
const load = Module._load
Module._load = (name, ...rest) => (name === 'vscode' ? vscode : load(name, ...rest))

const chats = require('../lib/chat')
const hub = require('../lib/hub')
let started, limits, running, hasLimit, asked, models
chats.Chat = class extends chats.Chat {
  constructor(options) {
    const start = (program, args, more) => {
      const from = args.indexOf('--') // after the limits
      started.push({ limits: args.slice(0, from), claude: args[from + 1], args: args.slice(from + 2), folder: more.cwd })
      return running = spawn(process.execPath, [path.join(__dirname, 'fake-claude.js'), ...args.slice(from + 2)], more)
    }
    super({ ...options, start })
  }
}
chats.readModels = async options => (asked.push(options), models())
hub.limitAll = async all => (limits.push(all), hasLimit)
const extension = require('../extension')

const SESSION = '11111111-2222-4333-8444-555555555555'
let folder, context, sessions, log
const until = async isTrue => {
  for (let tries = 0; !isTrue(); tries++) {
    assert.ok(tries < 300, `waited too long for ${isTrue}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
/** Whether the chat is in a state that it came to after work. */
const is = (panel, state) => () =>
  panel.last('state')?.state.is === state && panel.sent.some(message => message.type === 'state' && message.state.is === 'working')
const texts = panel => panel.sent.flatMap(message => message.items ?? []).filter(item => item.kind === 'text').map(item => item.text)
const rows = async node => (await view.getChildren(node)).map(one => [one, view.getTreeItem(one)])
const argument = (name, from = started.at(-1)) => from.args[from.args.indexOf(name) + 1]

before(async () => {
  folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-hub-')))
  await fs.mkdir(path.join(folder, 'dev-tools/scripts/hub'), { recursive: true })
  await fs.mkdir(path.join(folder, 'game/tree'), { recursive: true })
  await fs.writeFile(path.join(folder, 'game/a.js'), '')
  // Claude Code's own folder, so that the real logs are never read
  process.env.CLAUDE_CONFIG_DIR = path.join(folder, 'claude')
  process.env.HOME = folder // and the real runs neither
  await fs.mkdir(path.join(folder, 'claude/projects/game'), { recursive: true })
  await fs.mkdir(path.join(folder, 'claude/sessions'))
  log = path.join(folder, `claude/projects/game/${SESSION}.jsonl`)
  await fs.writeFile(log, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Earlier' } }))
  hub.findHome = async () => path.join(folder, 'dev-tools')
})
after(() => fs.rm(folder, { recursive: true }))

beforeEach(async () => {
  ;[commands, panels, said, started, limits, opened, press, hasLimit, asked] = [{}, [], [], [], [], [], undefined, true, []]
  models = () => [{ value: 'big', name: 'Big', about: 'Slow' }]
  settings = { permissionMode: 'manual', assistantFolder: '', memory: 3, cores: 2, claude: 'claude' }
  const now = Date.now() / 1000
  sessions = [
    { id: SESSION, agent: 'claude', name: 'Fix login', folder: path.join(folder, 'game/tree'), log, last: now - 7200, in_use: false },
    { id: SESSION.replace('1', '2'), agent: 'claude', name: 'Busy', folder: path.join(folder, 'gone'), log, last: now, in_use: true },
    { id: 'codex-1', agent: 'codex', name: 'Paint', folder, log, last: now - 200_000, in_use: false },
  ]
  const list = JSON.stringify({ projects: [{ name: 'game', folder: path.join(folder, 'game'), last: now - 600, sessions }] })
  await fs.writeFile(path.join(folder, 'dev-tools/scripts/hub/list-sessions.py'), `print(${JSON.stringify(list)})`)
  const kept = { trusted: [folder] }
  context = {
    extensionUri: at('/ext'), subscriptions: [],
    globalState: { get: name => kept[name], update: async (name, value) => void (kept[name] = value) },
  }
  await extension.activate(context)
})
afterEach(async () => {
  context.subscriptions.forEach(one => one.dispose())
  await fs.rm(path.join(folder, 'agent-hub'), { recursive: true, force: true })
})

test('every command, view and setting has the same name in the manifest and the code', async () => {
  assert.deepEqual(Object.keys(commands).sort(), manifest.contributes.commands.map(one => one.command).sort())
  assert.equal(tree.id, manifest.contributes.views.agentHub[0].id)
  assert.deepEqual(Object.keys(settings).sort(), Object.keys(manifest.contributes.configuration.properties).map(name => name.split('.')[1]).sort())
  for (const setting of Object.values(manifest.contributes.configuration.properties)) {
    assert.equal(setting.scope, 'machine') // a project must not choose the program or its permissions
  }
})

test('the list shows the assistant, and the projects with their sessions', async () => {
  const [[, assistant], [project, row]] = await rows()
  assert.equal(assistant.label, 'Assistant')
  assert.deepEqual([row.label, row.description, row.collapsibleState], ['game', '10 min', 1])
  assert.deepEqual((await rows(project)).map(([, one]) => [one.label, one.description, one.iconPath.id]), [
    ['Fix login', 'Claude, 2 h', 'history'], ['Busy', 'Claude, in use', 'pulse'], ['Paint', 'Codex, 2 days', 'history'],
  ])
  assert.match((await rows(project))[0][1].tooltip, new RegExp(`claude --resume ${SESSION}$`))
})

test('when the projects cannot be read, the assistant is still there', async () => {
  await fs.writeFile(path.join(folder, 'dev-tools/scripts/hub/list-sessions.py'), 'raise SystemExit("no logs")')
  const list = await rows()
  assert.deepEqual(list.map(([node]) => node.kind), ['assistant', 'problem'])
  assert.match(list[1][1].description, /no logs/)
})

test('the assistant starts around the clone, with its rules and limits, and comes back later', async () => {
  await Promise.all([commands['agentHub.assistant'](), commands['agentHub.assistant']()]) // two quick clicks
  assert.equal(panels.length, 1)
  const [panel] = panels
  panel.receive({ type: 'ready' })
  assert.deepEqual([panel.last('all').items, panel.last('all').state.name], [[], 'Assistant'])
  assert.equal(started.length, 0) // nothing runs before the first message
  panel.receive({ type: 'send', text: 'hello' })
  await until(is(panel, 'idle'))
  assert.equal(texts(panel).at(-1), 'Hello')
  assert.equal(started[0].folder, folder)
  assert.match(argument('--append-system-prompt'), /the assistant of Agent Hub/)
  assert.ok(started[0].limits.includes('--property=MemoryMax=3G'))
  assert.deepEqual(limits, [{ memory: 3, cores: 2 }])

  panel.dispose()
  assert.equal(view.conversations.size, 0)
  await commands['agentHub.assistant']()
  panels[1].receive({ type: 'ready' })
  assert.equal(panels[1].last('all').items[0].text, 'Earlier')
  panels[1].receive({ type: 'send', text: 'hello' })
  await until(is(panels[1], 'idle'))
  assert.equal(argument('--resume'), SESSION)

  await commands['agentHub.newAssistant']()
  panels[2].receive({ type: 'ready' })
  assert.deepEqual(panels[2].last('all').items, [])
  assert.equal(view.conversations.size, 1)
})

test('an assistant at work is not thrown away', async () => {
  await commands['agentHub.assistant']()
  panels[0].receive({ type: 'send', text: 'long' })
  await commands['agentHub.newAssistant']()
  assert.match(said[0], /still at work/)
  assert.equal(panels.length, 1)
})

test('a session goes on where it was', async () => {
  const [, [project]] = await rows()
  const [[session]] = await rows(project)
  await commands['agentHub.openSession'](session)
  await commands['agentHub.openSession'](session)
  assert.deepEqual([panels.length, panels[0].shown], [1, 2])
  panels[0].receive({ type: 'send', text: 'hello' })
  await until(is(panels[0], 'idle'))
  assert.deepEqual([argument('--resume'), started[0].folder], [SESSION, path.join(folder, 'game/tree')])
  assert.ok(!started[0].args.includes('--append-system-prompt'))
})

test('a session whose folder is gone goes on in the project', async () => {
  const [, [project]] = await rows()
  const [, [session]] = await rows(project)
  await commands['agentHub.openSession'](session)
  panels[0].receive({ type: 'send', text: 'hello' })
  await until(is(panels[0], 'idle'))
  assert.equal(started[0].folder, path.join(folder, 'game'))
})

test('a session that is open elsewhere goes on only after a yes, however it was opened', async () => {
  const procStart = (await fs.readFile(`/proc/${process.ppid}/stat`, 'utf8')).split(') ').at(-1).split(' ')[19]
  const other = path.join(folder, 'claude/sessions/1.json')
  await fs.writeFile(other, JSON.stringify({ pid: process.ppid, procStart, sessionId: SESSION }))
  await context.globalState.update('assistant', SESSION)
  await commands['agentHub.assistant']()
  const [panel] = panels
  panel.receive({ type: 'send', text: 'hello' })
  await until(() => panel.last('unsent'))
  assert.deepEqual([panel.last('unsent').text, started.length], ['hello', 0])
  assert.match(said[0], /open in another window/)
  press = 'Go on anyway'
  panel.receive({ type: 'send', text: 'hello' })
  panel.receive({ type: 'send', text: 'hello' }) // while it runs, there is nothing to ask
  await until(() => texts(panel).filter(text => text === 'Hello').length === 2)
  assert.deepEqual([said.length, started.length], [2, 1])
  await fs.rm(other)
})

test('nothing starts in a folder before the owner trusts it', async () => {
  await context.globalState.update('trusted', [path.join(folder, 'game/tree')])
  const [, [project]] = await rows()
  await commands['agentHub.newChat'](project)
  const [panel] = panels
  panel.receive({ type: 'send', text: 'hello' })
  await until(() => panel.last('unsent'))
  assert.equal(said[0], `Do you trust everything in ${path.join(folder, 'game')}?`)
  assert.equal(started.length, 0)
  press = 'Trust this folder'
  panel.receive({ type: 'send', text: 'hello' })
  await until(is(panel, 'idle'))
  const [, [session]] = await rows(project)
  await commands['agentHub.openSession'](session)
  panels[1].receive({ type: 'send', text: 'hello' })
  await until(is(panels[1], 'idle'))
  assert.deepEqual([said.length, started.length], [2, 2])
  assert.equal(context.globalState.get('trusted').length, 2)

  await context.globalState.update('trusted', undefined)
  vscode.workspace.workspaceFolders = [{ uri: { fsPath: folder } }] // VS Code has asked for this one
  await commands['agentHub.assistant']()
  panels[2].receive({ type: 'send', text: 'hello' })
  await until(is(panels[2], 'idle'))
  assert.equal(said.length, 2)
  vscode.workspace.workspaceFolders = undefined
})

test('a link does not widen what the owner trusts', async () => {
  for (const name of ['shop/one', 'shop/two', 'real']) {
    await fs.mkdir(path.join(folder, name), { recursive: true })
  }
  const [one, two] = [path.join(folder, 'shop/one'), path.join(folder, 'shop/two')]
  await context.globalState.update('trusted', [one])
  assert.deepEqual([await view.trusts(one), await view.trusts(two)], [one, null])
  await fs.symlink(path.join(folder, 'real'), path.join(one, 'link'))
  assert.equal(await view.trusts(path.join(one, 'link')), null) // it leads out of the trusted folder
  await fs.rm(one, { recursive: true })
  await fs.symlink(path.join(folder, 'shop'), one) // the trusted folder is now a link to the one around it
  assert.deepEqual([await view.trusts(one), await view.trusts(two)], [null, null])
  assert.equal(said.at(-2), `Do you trust everything in ${path.join(folder, 'shop')}?`) // where it really is
  vscode.workspace.workspaceFolders = [{ uri: { fsPath: one } }, { uri: { fsPath: '/no/such/folder' } }]
  assert.equal(await view.trusts(two), two) // VS Code has asked for the folder behind this link
  vscode.workspace.workspaceFolders = undefined
})

test('every chat lists the models before its first message, and Claude Code is asked once', async () => {
  const [, [project]] = await rows()
  const first = panel => panel.last('state')?.state.models[0]?.name
  models = () => Promise.reject(new Error('not there'))
  await commands['agentHub.newChat'](project)
  await until(() => view.models === null)
  models = () => [{ value: 'big', name: 'Big', about: 'Slow' }]
  await commands['agentHub.newChat'](project) // asks again, for both
  await until(() => panels.every(panel => first(panel) === 'Big'))
  await commands['agentHub.newChat'](project)
  await until(() => first(panels[2]) === 'Big')
  assert.deepEqual([asked.length, started.length, said.length], [2, 0, 0])
  assert.deepEqual([asked[1].claude, asked[1].limits], ['claude', { memory: 3, cores: 2 }])
  assert.equal(asked[1].folder, path.join(__dirname, '..')) // no project, so nothing to trust
})

test('a chat starts the newest Claude Code at that moment, or the one in the settings', async () => {
  const newest = hub.newestClaude
  settings.claude = ''
  hub.newestClaude = async ({ id }) => `/old/${id}`
  const [, [project]] = await rows()
  await commands['agentHub.newChat'](project)
  hub.newestClaude = async ({ id }) => `/new/${id}` // updated while the chat was open
  panels[0].receive({ type: 'send', text: 'hello' })
  await until(is(panels[0], 'idle'))
  hub.newestClaude = newest
  assert.equal(started[0].claude, '/new/anthropic.claude-code')
  settings.claude = '/my/claude'
  assert.equal(await view.claude(), '/my/claude')
})

test('a chat starts in the folder that the owner said yes to, and in no other', async () => {
  const [yes, other, link] = ['asked/yes', 'asked/other', 'asked/link'].map(name => path.join(folder, name))
  await fs.mkdir(yes, { recursive: true })
  await fs.mkdir(other)
  await fs.symlink(yes, link)
  await context.globalState.update('trusted', [])
  const whileAsked = change => async () => (await change(), 'Trust this folder')

  await view.start({ folder: link })
  press = whileAsked(async () => (await fs.rm(link), await fs.symlink(other, link)))
  panels[0].receive({ type: 'send', text: 'hello' })
  await until(is(panels[0], 'idle'))
  assert.deepEqual([said, started[0].folder], [[`Do you trust everything in ${yes}?`], yes])

  await context.globalState.update('trusted', [])
  await view.start({ folder: yes })
  press = whileAsked(async () => (await fs.rm(yes, { recursive: true }), await fs.symlink(other, yes)))
  panels[1].receive({ type: 'send', text: 'hello' })
  await until(() => said.length === 3)
  assert.match(said[2], /replaced by a link/)
  assert.deepEqual([panels[1].last('unsent').text, started.length], ['hello', 1])
})

test('a limit that could not be set is told once', async () => {
  hasLimit = false
  const [, [project]] = await rows()
  await commands['agentHub.newChat'](project)
  await commands['agentHub.newChat'](project)
  assert.equal(said.length, 1)
  assert.match(said[0], /could not limit/)
})

test('a Codex session goes on in a new chat that knows its log', async () => {
  const [, [project]] = await rows()
  const [, , [session]] = await rows(project)
  await commands['agentHub.openSession'](session)
  panels[0].receive({ type: 'send', text: 'hello' })
  await until(is(panels[0], 'idle'))
  assert.ok(!started[0].args.includes('--resume'))
  assert.ok(argument('--append-system-prompt').includes(log))
  const { saved } = panels[0].last('state')
  panels[0].dispose()
  const panel = new Panel('Paint') // after a restart
  await serializer.deserializeWebviewPanel(panel, { ...saved, session: null })
  panel.receive({ type: 'send', text: 'hello' })
  await until(is(panel, 'idle'))
  assert.ok(argument('--append-system-prompt').includes(log))
})

test('a chat goes on without its tab, and says when it needs an answer', async () => {
  const [, [project]] = await rows()
  await commands['agentHub.newChat'](project)
  const [panel] = panels
  panel.receive({ type: 'send', text: 'write' })
  await until(() => panel.title === 'write') // after its first message
  panel.dispose()
  press = 'Open'
  await until(() => panels.length === 2) // "Open" in the message shows it again
  assert.deepEqual([said[0], tree.badge.value, panels[1].title], ['write needs your answer.', 1, 'write'])
  const [, [chat, row]] = await rows()
  assert.deepEqual([chat.kind, row.label, row.description, row.iconPath.id], ['chat', 'write', 'game', 'bell-dot'])
  panels[1].receive({ type: 'ready' })
  const asked = panels[1].last('all').items.find(item => item.isOpen)
  panels[1].receive({ type: 'answer', id: asked.id, answer: { allow: true } })
  await until(is(panels[1], 'idle'))
  assert.equal(tree.badge, undefined)
  panels[1].dispose()
  assert.equal(view.conversations.size, 0)

  await commands['agentHub.newChat'](project)
  panels[2].receive({ type: 'send', text: 'hello' })
  panels[2].dispose()
  assert.equal(view.conversations.size, 1)
  await until(() => view.conversations.size === 0) // it is done, and nobody looks at it

  await commands['agentHub.newChat'](project)
  panels[3].receive({ type: 'send', text: 'background' })
  await until(is(panels[3], 'background'))
  panels[3].dispose()
  await commands['agentHub.show']((await rows())[1][0])
  await until(() => texts(panels[4]).at(-1) === 'It is done')
})

test('a tab comes back after a restart, and nothing runs before the next message', async () => {
  const panel = new Panel('game')
  await serializer.deserializeWebviewPanel(panel, { session: SESSION, folder, name: 'Fix login', isAssistant: false })
  panel.receive({ type: 'ready' })
  assert.deepEqual([panel.last('all').items.length, panel.last('all').saved.session, started.length], [1, SESSION, 0])
  for (const saved of [undefined, { folder: '/no/such/folder' }]) {
    const other = new Panel('x')
    let isClosed = false
    other.onDidDispose(() => (isClosed = true))
    await Promise.resolve(serializer.deserializeWebviewPanel(other, saved)).catch(() => {})
    assert.ok(isClosed)
  }
})

const RUN = '20270102-030000-ab-12'
const inRun = (...parts) => path.join(folder, 'agent-hub/runs', RUN, ...parts)
const keep = (file, value) => fs.writeFile(inRun(file), typeof value === 'string' ? value : JSON.stringify(value))
/** What the task runner writes when it starts, here with this process as the runner. */
const startRun = async () => {
  const start = (await fs.readFile('/proc/self/stat', 'utf8')).split(') ').at(-1).split(' ')[19]
  const part = (name, agent) => ({ name, agent, minutes: 15 })
  await fs.mkdir(inRun('page'), { recursive: true })
  await fs.mkdir(inRun('sky'), { recursive: true })
  await keep('plan.json', { ticket: 'AB-12', branch: 'feat/ab-12-night-sky', parts: [part('page', 'claude'), part('sky', 'codex'), part('later', 'claude')] })
  await keep('run.json', { result: 'running', process: { pid: process.pid, start } })
  await keep('page/brief.txt', 'Goal: the page\n')
  await keep('sky/brief.txt', 'Goal: the sky\n')
  const before = new Date(Date.now() - 200_000)
  await fs.utimes(inRun('sky/brief.txt'), before, before)
}
const line = value => `${JSON.stringify(value)}\n`
const claudeSays = text => line({ type: 'assistant', message: { id: text, content: [{ type: 'text', text }] } })
const shownIn = (panel, text) => () => panel.sent.some(({ items }) => items?.some(item => item.text === text))
const workerRows = async () => {
  const [, workers] = await rows()
  const [run] = await rows(workers[0])
  return [workers[1], run[1], ...(await rows(run[0])).map(([, row]) => row)]
}

test('a split task comes into the list by itself, with what each worker does', async () => {
  assert.deepEqual((await rows()).map(([node]) => node.kind), ['assistant', 'project'])
  let drawn = 0
  view.onDidChangeTreeData(() => drawn++)
  await fs.mkdir(inRun())
  await until(() => view.next) // a new folder, in which nothing is written yet
  await startRun()
  for (const [name, plan] of [['20270102-040000-broken', {}], ['20270101-030000-ab-3', { ticket: 'AB-3', branch: 'ab-3', parts: [] }]]) {
    await fs.mkdir(inRun('..', name))
    await fs.writeFile(inRun('..', name, 'plan.json'), JSON.stringify(plan))
  }
  await until(() => view.runs.length === 2)
  assert.deepEqual(view.runs.map(run => [run.ticket, run.isRunning]), [['AB-12', true], ['AB-3', false]])
  await until(() => drawn > 0)
  const [workers, run, ...parts] = await workerRows()
  assert.deepEqual([workers.label, workers.description, workers.collapsibleState], ['Workers', '2 at work', 2])
  assert.deepEqual([run.label, run.description, run.collapsibleState], ['AB-12: night sky', 'at work', 2])
  assert.deepEqual(parts.map(row => [row.label, row.description, row.iconPath.id]), [
    ['page', 'Claude, at work, 0 of 15 min', 'loading~spin'], ['sky', 'Codex, at work, 3 of 15 min', 'loading~spin'],
    ['later', 'Claude, waits for its turn', 'clock'],
  ])

  await keep('page/record.json', { result: 'passed', seconds: 130 })
  await keep('sky/record.json', { result: 'failed', seconds: 40, reason: 'Stopped' })
  await fs.mkdir(inRun('later'))
  await keep('later/record.json', { result: 'not_started', seconds: 0, reason: 'The run stopped first' })
  await keep('run.json', { result: 'failed', reason: 'Not every part passed', checks: [] })
  await until(() => !view.runs[0].isRunning)
  const [after, failed, ...done] = await workerRows()
  assert.deepEqual([after.description, after.id, failed.description, failed.id], ['', workers.id, 'failed', run.id]) // stays open
  assert.match(failed.tooltip, /Not every part passed/)
  assert.deepEqual(done.map(row => [row.description, row.iconPath.id, row.tooltip]), [
    ['Claude, passed, 2 min', 'pass', 'Claude, passed, 2 min'], ['Codex, failed, under 1 min', 'error', 'Stopped'],
    ['Claude, not started', 'circle-slash', 'The run stopped first'],
  ])
  view.startingUntil = 0
  await view.follow()
  assert.equal(view.next, null)
  for (const [result, checks, expected] of [
    ['joined', [], 'joined, not checked'], ['joined', [{ result: 'failed' }, { result: 'passed' }], 'check passed'],
  ]) {
    await keep('run.json', { result, checks })
    await until(() => view.runs[0].state === expected) // nobody has to refresh the list after a check
    assert.equal((await workerRows())[1].description, expected)
  }
  await fs.rm(inRun(), { recursive: true })
  await until(() => view.runs.length === 1)
  await view.follow()
  await assert.rejects(fs.access(inRun()))
})

test('nothing looks at the workers when none is at work', async () => {
  await startRun()
  await until(() => view.runs[0]?.isRunning && view.next)
  view.startingUntil = 0
  await view.follow()
  assert.ok(view.next) // a worker is at work
  let drawn = 0
  view.onDidChangeTreeData(() => drawn++)
  await view.follow()
  assert.equal(drawn, 0) // nothing is new
  await keep('run.json', { result: 'running', process: { pid: process.pid, start: '1' } }) // another process has its number
  await until(() => view.next === null)
  assert.deepEqual((await workerRows()).map(row => row.description), [
    '', 'stopped', 'Claude, stopped', 'Codex, stopped', 'Claude, not started',
  ])
  await startRun()
  view.dispose()
  await view.follow()
  assert.equal(view.next, null) // VS Code is closing
})

test('the owner watches a worker while it works, and sees how it ended', async () => {
  await startRun()
  await keep('page/stdout.log', claudeSays('I start') + claudeSays('Grün').slice(0, 75))
  await commands['agentHub.openWorker']({ run: RUN, part: 'page' })
  const [panel] = panels
  panel.receive({ type: 'ready' })
  assert.equal(panel.title, 'page (AB-12)')
  const { items, state, saved } = panel.last('all')
  assert.deepEqual(items.map(({ kind, text }) => [kind, text]), [['you', 'Goal: the page'], ['text', 'I start']])
  assert.deepEqual(state, { isWorker: true, is: 'working', about: 'Claude, at work, 0 of 15 min' })

  const reads = id => line({
    type: 'assistant', message: { id, content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: inRun('trees/page/a.js') } }] },
  })
  const result = line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'one', content: 'x' }] } })
  const answer = line({ type: 'result', subtype: 'success', result: 'Grün' }) // the same again
  await keep('page/stdout.log', claudeSays('I start') + claudeSays('Grün') + reads('one') + result + reads('two') + answer)
  await Promise.all([view.follow(), view.follow()]) // each line is read once
  await until(shownIn(panel, 'Grün'))
  // The line has a short name for its own file, and the details have what the worker really did.
  await until(() => panel.sent.some(({ items }) => items?.some(item => item.about === 'a.js' && item.input.file_path === inRun('trees/page/a.js'))))
  for (const tree of ['joined', 'page']) { // the worker's own folder comes first while it is there
    await fs.mkdir(inRun('trees', tree), { recursive: true })
    await fs.writeFile(inRun('trees', tree, 'a.js'), '')
    for (const [href, number] of [['a.js', 1], [`${inRun('trees/page/a.js')}#L7`, 7], [`file://${inRun('trees/page/a.js')}:3`, 3]]) {
      panel.receive({ type: 'link', href })
      await until(() => opened.at(-1) === `${inRun('trees', tree, 'a.js')}:${number}`)
    }
  }
  const web = `https://a.b${inRun('trees/page/a.js')}`
  panel.receive({ type: 'link', href: web })
  await until(() => opened.at(-1) === web) // not a file of the worker
  await keep('page/stderr.log', 'no login\n')
  await keep('page/record.json', { result: 'failed', seconds: 70, reason: 'Exited 1; inspect its stderr.log' })
  await keep('run.json', { result: 'failed', checks: [] })
  const end = 'Claude, failed, 1 min. Exited 1; inspect its stderr.log\nno login'
  await until(shownIn(panel, end))
  await view.follow()
  await until(() => panel.last('state').state.is === 'idle')
  panel.receive({ type: 'ready' })
  assert.deepEqual(panel.last('all').items.map(item => item.state ?? item.text), ['Goal: the page', 'I start', 'Grün', 'done', 'stopped', end])
  assert.ok(panel.last('all').items.at(-1).isError)

  await commands['agentHub.openWorker']({ run: RUN, part: 'page' })
  assert.deepEqual([panels.length, panel.shown], [1, 2])
  panel.dispose()
  assert.equal(view.workers.size, 0)
  const back = new Panel('page') // after a restart
  await serializer.deserializeWebviewPanel(back, saved)
  back.receive({ type: 'ready' })
  assert.equal(back.last('all').items.at(-1).text, end)
  assert.equal(back.last('all').items.length, 6)
  const gone = new Panel('x')
  let isClosed = false
  gone.onDidDispose(() => (isClosed = true))
  await serializer.deserializeWebviewPanel(gone, { worker: { run: 'none', part: 'page' } })
  assert.ok(isClosed)
  assert.equal(started.length, 0)
})

test('a log that holds only how Claude ended shows that', async () => {
  await startRun()
  await keep('page/stdout.log', line({ type: 'result', subtype: 'success', result: 'All done' }))
  await commands['agentHub.openWorker']({ run: RUN, part: 'page' })
  await until(shownIn(panels[0], 'All done'))
  panels[0].dispose()
  await keep('page/stdout.log', line({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in' }))
  await commands['agentHub.openWorker']({ run: RUN, part: 'page' })
  await until(shownIn(panels[1], 'Not logged in'))
  assert.ok(panels[1].sent.flatMap(({ items }) => items ?? []).find(item => item.text === 'Not logged in').isError)
})

test('the owner can stop a worker, but not write to it', async () => {
  const bin = path.join(folder, 'bin')
  await fs.mkdir(bin)
  const systemctl = code => fs.writeFile(path.join(bin, 'systemctl'), `#!/bin/sh\necho "$@" >> "$HOME/stopped"\necho no bus >&2\nexit ${code}\n`, { mode: 0o755 })
  await systemctl(1)
  const { PATH } = process.env
  process.env.PATH = `${bin}:${PATH}`
  await startRun()
  await keep('sky/stdout.log', line({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'I draw' } }))
  await commands['agentHub.openWorker']({ run: RUN, part: 'sky' })
  const [panel] = panels
  await until(shownIn(panel, 'I draw'))
  const count = () => fs.readFile(path.join(folder, 'stopped'), 'utf8').then(text => text.trim().split('\n'), () => [])
  panel.receive({ type: 'send', text: 'hello' })
  panel.receive({ type: 'stop' })
  await until(() => said.length > 0)
  assert.match(said[0], /no bus/)
  await assert.rejects(fs.access(inRun('sky/stopped'))) // the worker goes on
  await commands['agentHub.openWorker']({ run: RUN, part: 'page' })
  panels[1].receive({ type: 'stop' })
  await until(() => said.length > 1)
  await keep('page/record.json', { result: 'passed', seconds: 70 })
  await until(shownIn(panels[1], 'Claude, passed, 1 min.'))
  assert.ok(!shownIn(panels[1], 'It was done before it could be stopped.')())
  await systemctl(5) // it has ended already
  panel.receive({ type: 'stop' })
  for (let tries = 0; (await count()).length < 3 && tries < 100; tries++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(await fs.readFile(inRun('sky/stopped'), 'utf8'), '') // for the task runner
  process.env.PATH = PATH
  await keep('sky/record.json', { result: 'passed', seconds: 40 })
  await until(shownIn(panel, 'It was done before it could be stopped.'))
  assert.deepEqual(await count(), ['sky', 'page', 'sky'].map(part => `--user stop agent-hub-${RUN}-${part}.scope`))
  assert.deepEqual([said.length, started.length], [2, 0])
})

test('a link opens a web page or a file, and nothing else', async () => {
  const [, [project]] = await rows()
  await commands['agentHub.newChat'](project)
  for (const href of ['https://a.b/c', 'a.js#L7', `file://${folder}/game/a.js`, 'a.js:3:1']) {
    const count = opened.length
    panels[0].receive({ type: 'link', href })
    await until(() => opened.length > count)
  }
  const file = path.join(folder, 'game/a.js')
  assert.deepEqual(opened, ['https://a.b/c', `${file}:7`, `${file}:1`, `${file}:3`])
  for (const href of ['command:workbench.action.quit', 'vscode://x', 'none.js', '.', '%']) {
    const count = said.length
    panels[0].receive({ type: 'link', href })
    await until(() => said.length > count)
  }
  assert.equal(opened.length, 4)
})

test('the page runs only its own two scripts', async () => {
  await commands['agentHub.assistant']()
  const { html, options } = panels[0].webview
  assert.match(html, /default-src 'none'; style-src https:\/\/csp; script-src 'nonce-[0-9a-f]{32}'"/)
  assert.equal(html.match(/<script nonce="[0-9a-f]{32}" src="\/ext\/media\/\w+\.js"><\/script>/g).length, 2)
  assert.deepEqual(options.localResourceRoots.map(root => root.path), ['/ext/media'])
})

test('what is still at work ends with VS Code', async () => {
  await commands['agentHub.assistant']()
  panels[0].receive({ type: 'send', text: 'long' })
  await until(() => panels[0].last('items')?.items.some(item => item.kind === 'tool'))
  context.subscriptions.at(-1).dispose()
  await until(is(panels[0], 'idle'))
  assert.match(panels[0].last('items').items.at(-1).text, /closed/)
  await until(() => running.signalCode === 'SIGTERM')
  panels[0].receive({ type: 'send', text: 'hello' })
  await until(() => panels[0].last('unsent'))
  assert.equal(started.length, 1)
})
