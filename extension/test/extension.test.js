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
  TreeItemCollapsibleState: { None: 0, Collapsed: 1 },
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
afterEach(() => context.subscriptions.forEach(one => one.dispose()))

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
  panel.dispose()
  press = 'Open'
  await until(() => panels.length === 2) // "Open" in the message shows it again
  assert.deepEqual([said[0], tree.badge.value], ['write needs your answer.', 1])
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
