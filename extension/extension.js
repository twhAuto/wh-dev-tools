'use strict'
const { watch } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')

const vscode = require('vscode')

const { Chat, readModels } = require('./lib/chat')
const { readHistory } = require('./lib/history')
const hub = require('./lib/hub')
const { readRun, readRuns, runsFolder } = require('./lib/runs')
const { Tab } = require('./lib/tab')
const { AGENTS, Worker, describeWorker } = require('./lib/worker')

const ASSISTANT = 'Assistant'
const LOOK = 1000 // milliseconds between two looks at the workers while any is at work
const STARTING = 5000 // how long a new task may take to write down what it does

/** A chat and the tab that shows it. The tab can be closed while the chat goes on working. */
class Conversation extends Tab {
  constructor(hubView, chat, { isAssistant, codex }) {
    super(hubView.context.extensionUri)
    Object.assign(this, { hubView, chat, isAssistant, codex, wasWaiting: false, sending: Promise.resolve(), unsent: 0 })
    chat.on('item', item => this.put(item))
    chat.on('state', () => this.changed())
  }

  get title() {
    return this.chat.name ?? 'New chat'
  }

  get folders() {
    return [this.chat.folder]
  }

  list() {
    return this.chat.items.list
  }

  state() {
    return this.chat.state()
  }

  /** Whether nothing is left to do, also no message that still waits for a question before it is sent. */
  get isIdle() {
    return this.unsent === 0 && this.chat.state().is === 'idle'
  }

  /** What the page keeps so that the tab can come back after VS Code was restarted. */
  saved() {
    const { session, folder, name } = this.chat
    return { session, folder, name, isAssistant: this.isAssistant, codex: this.codex }
  }

  changed() {
    const state = this.state()
    this.update()
    if (this.isAssistant && this.chat.session) {
      this.hubView.context.globalState.update('assistant', this.chat.session)
    }
    const isWaiting = state.is === 'waiting'
    if (isWaiting && !this.wasWaiting && !this.panel?.active) {
      vscode.window.showInformationMessage(`${state.name ?? 'A chat'} needs your answer.`, 'Open').then(pressed => pressed && this.show())
    }
    this.wasWaiting = isWaiting
    if (!this.panel && this.isIdle) {
      this.hubView.forget(this)
    }
    this.hubView.redraw()
  }

  closed() {
    if (this.isIdle) {
      this.hubView.forget(this)
    }
  }

  /** Ask the owner what has to be asked before the program starts, and say whether it may. */
  async mayStart() {
    const { chat, hubView } = this
    const folder = await hubView.trusts(chat.folder)
    if (!folder || !(await hubView.mayGoOn(chat.session))) {
      return false
    }
    chat.claude = await hubView.claude()
    if ((await fs.realpath(folder)) !== folder) {
      throw new Error(`${folder} was replaced by a link to another folder. Nothing was started.`)
    }
    chat.folder = folder // not the name it was opened by, which can lead somewhere else since the question
    return true
  }

  /** Send a message. Only this can start the program. */
  async send(text) {
    const { chat, hubView } = this
    this.unsent++
    let maySend = false
    try {
      await this.sending // one after the other, in the order in which they were written
      maySend = chat.isRunning || (await this.mayStart())
    } finally {
      this.unsent--
      if (maySend && hubView.conversations.has(this)) {
        chat.send(text)
      } else {
        this.panel?.webview.postMessage({ type: 'unsent', text })
        this.changed()
      }
    }
  }

  received(message) {
    const { chat } = this
    switch (message.type) {
      case 'send':
        this.sending = this.send(message.text).catch(error => void vscode.window.showErrorMessage(`Agent Hub: ${error.message}`))
        break
      case 'answer':
        chat.answer(message.id, message.answer)
        break
      case 'stop':
        chat.stop()
        break
      case 'mode':
        chat.setMode(message.value)
        break
      case 'model':
        chat.setModel(message.value)
        break
      default:
        super.received(message)
    }
  }
}

const isFolder = async folder => Boolean((await fs.stat(folder).catch(() => null))?.isDirectory())

const ICONS = { working: 'loading~spin', background: 'loading~spin', waiting: 'bell-dot', idle: 'comment' }
const WORKER_ICONS = { waiting: 'clock', working: 'loading~spin', passed: 'pass', failed: 'error' }

const age = last => {
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - last) / 60))
  return minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`
}

/** What a split task is about: its ticket, and the words that follow it in the name of its branch. */
const nameOfRun = ({ ticket, branch }) => {
  const words = branch.slice(branch.toLowerCase().indexOf(ticket.toLowerCase()) + ticket.length).replace(/[-_/]+/g, ' ').trim()
  return words ? `${ticket}: ${words}` : ticket
}

/** The list in the side bar: the assistant, the workers, the open chats, and the projects with their sessions. */
class HubView {
  #changed = new vscode.EventEmitter()
  onDidChangeTreeData = this.#changed.event
  conversations = new Set()
  workers = new Set() // the tabs that show one
  projects = null
  runs = []
  #following = Promise.resolve()
  #isClosed = false
  #watchers = new Map() // by folder

  constructor(context, home) {
    Object.assign(this, { context, home })
  }

  redraw() {
    this.#changed.fire()
    const waiting = [...this.conversations].filter(({ chat }) => chat.state().is === 'waiting').length
    if (this.tree) {
      this.tree.badge = waiting ? { value: waiting, tooltip: `${waiting} waiting for your answer` } : undefined
    }
  }

  /** Notice each new task of the task runner, also one that was started in a terminal. */
  async watchRuns() {
    await fs.mkdir(runsFolder(), { recursive: true, mode: 0o700 }).catch(() => {})
    this.#watch(runsFolder(), () => {
      this.startingUntil = Date.now() + STARTING
      this.follow()
    })
  }

  #watch(folder, changed) {
    try {
      const watcher = watch(folder, (event, file) => changed(file))
      watcher.on('error', () => {})
      this.#watchers.set(folder, watcher)
    } catch {
      // Without it, the list shows what is new when it is opened or refreshed.
    }
  }

  /** Notice a new result of the tasks in the list. A check can come long after the workers are done. */
  #watchResults() {
    const folders = [runsFolder(), ...this.runs.map(run => path.join(runsFolder(), run.name))]
    for (const [folder, watcher] of this.#watchers) {
      if (!folders.includes(folder)) {
        watcher.close()
        this.#watchers.delete(folder)
      }
    }
    for (const folder of folders.slice(1).filter(one => !this.#watchers.has(one))) {
      this.#watch(folder, file => file === 'run.json' && this.follow())
    }
  }

  /** Look at what the workers do, and again every second while any is at work. */
  follow() {
    this.#following = this.#following.then(() => this.#follow())
    return this.#following
  }

  async #follow() {
    const before = JSON.stringify(this.runs)
    this.runs = await readRuns().catch(() => this.runs)
    await Promise.allSettled([...this.workers].map(worker => worker.follow()))
    if (JSON.stringify(this.runs) !== before) {
      this.redraw()
    }
    clearTimeout(this.next)
    this.next = null
    if (this.#isClosed) {
      return
    }
    this.#watchResults()
    if (this.runs.some(run => run.isRunning) || Date.now() < this.startingUntil) {
      this.next = setTimeout(() => this.follow(), LOOK)
    }
  }

  async openWorker({ run: runName, part: partName }, panel) {
    const open = [...this.workers].find(one => one.run === runName && one.part.name === partName)
    const run = open ? null : await readRun(runName)
    const part = run?.parts.find(({ name }) => name === partName)
    if (!part) { // open already, or gone
      panel?.dispose()
      open?.show()
      return
    }
    const worker = new Worker(this.context.extensionUri, run, part, () => this.workers.delete(worker))
    this.workers.add(worker)
    worker.show(panel)
    await this.follow()
  }

  async refresh() {
    await this.follow()
    try {
      this.projects = await hub.readProjects(this.home)
      this.problem = null
    } catch (error) {
      this.problem = error.message
    }
    this.redraw()
  }

  async getChildren(node) {
    if (node) {
      return {
        workers: () => this.runs.map(run => ({ kind: 'run', run })),
        run: () => node.run.parts.map(part => ({ kind: 'worker', run: node.run, part })),
        project: () => node.project.sessions.map(session => ({ kind: 'session', session, project: node.project })),
      }[node.kind]?.() ?? []
    }
    if (!this.projects && !this.problem) {
      await this.refresh()
    }
    return [
      { kind: 'assistant' },
      ...(this.runs.length ? [{ kind: 'workers' }] : []),
      ...[...this.conversations].filter(one => !one.isAssistant).map(conversation => ({ kind: 'chat', conversation })),
      ...(this.problem ? [{ kind: 'problem' }] : []),
      ...(this.projects ?? []).map(project => ({ kind: 'project', project })),
    ]
  }

  getTreeItem(node) {
    const { TreeItem, TreeItemCollapsibleState: Collapsible, ThemeIcon } = vscode
    const make = (label, icon, fields) =>
      Object.assign(new TreeItem(label, fields.collapsible ?? Collapsible.None), { iconPath: new ThemeIcon(icon), contextValue: node.kind }, fields)
    if (node.kind === 'assistant') {
      const open = this.assistant()
      return make(ASSISTANT, open ? ICONS[open.chat.state().is].replace('comment', 'hubot') : 'hubot', {
        description: 'Leads the work in all projects', command: { command: 'agentHub.assistant', title: 'Open' },
      })
    }
    if (node.kind === 'workers') {
      const working = this.runs.flatMap(run => run.parts).filter(part => part.state === 'working').length
      return make('Workers', 'organization', {
        description: working ? `${working} at work` : '', tooltip: 'The latest tasks that were split between agents',
        // A new task opens the list. Until then, it stays as the owner left it.
        id: `workers ${this.runs[0].name}`, collapsible: this.runs[0].isRunning ? Collapsible.Expanded : Collapsible.Collapsed,
      })
    }
    if (node.kind === 'run') {
      const { run } = node
      return make(nameOfRun(run), 'list-tree', {
        description: run.state, tooltip: [run.branch, run.reason, path.join(runsFolder(), run.name)].filter(Boolean).join('\n'),
        id: run.name, collapsible: run.isRunning ? Collapsible.Expanded : Collapsible.Collapsed,
      })
    }
    if (node.kind === 'worker') {
      const { run, part } = node
      return make(part.name, WORKER_ICONS[part.state] ?? 'circle-slash', {
        description: describeWorker(part), tooltip: part.reason || describeWorker(part), id: `${run.name} ${part.name}`,
        command: { command: 'agentHub.openWorker', title: 'Open', arguments: [{ run: run.name, part: part.name }] },
      })
    }
    if (node.kind === 'chat') {
      const { chat } = node.conversation
      return make(chat.name ?? 'New chat', ICONS[chat.state().is], {
        description: path.basename(chat.folder), tooltip: chat.folder,
        command: { command: 'agentHub.show', title: 'Open', arguments: [node] },
      })
    }
    if (node.kind === 'problem') {
      return make('The projects could not be read', 'warning', { description: this.problem, tooltip: this.problem })
    }
    if (node.kind === 'project') {
      return make(node.project.name, 'repo', {
        description: age(node.project.last), tooltip: node.project.folder, collapsible: Collapsible.Collapsed,
        id: node.project.folder,
      })
    }
    const { agent, id, name, in_use: isInUse, last, folder } = node.session
    return make(name ?? 'No name', isInUse ? 'pulse' : 'history', {
      description: `${AGENTS[agent]}, ${isInUse ? 'in use' : age(last)}`,
      tooltip: `${name ?? 'No name'}\n${folder}\nIn the terminal: ${agent === 'codex' ? 'codex resume' : 'claude --resume'} ${id}`,
      command: { command: 'agentHub.openSession', title: 'Open', arguments: [node] },
    })
  }

  assistant() {
    return [...this.conversations].find(one => one.isAssistant)
  }

  /** VS Code is closing. Nobody would see what the chats still do. */
  dispose() {
    this.#isClosed = true
    clearTimeout(this.next)
    this.#watchers.forEach(watcher => watcher.close())
    const open = [...this.conversations]
    this.conversations.clear() // so that no message that still waits is sent
    open.forEach(({ chat }) => chat.close())
  }

  forget(conversation) {
    conversation.chat.close()
    this.conversations.delete(conversation)
    this.redraw()
  }

  limits() {
    const settings = vscode.workspace.getConfiguration('agentHub')
    return { memory: settings.get('memory'), cores: settings.get('cores') }
  }

  /** The Claude Code program to start. It can change while VS Code is open, when one of them is updated. */
  async claude() {
    return vscode.workspace.getConfiguration('agentHub').get('claude') ||
      hub.newestClaude(vscode.extensions.getExtension('anthropic.claude-code'))
  }

  /** Fill the model menus of the chats. Claude Code is asked once in each window. */
  async offerModels() {
    this.models ??= this.claude().then(claude => readModels({ claude, folder: __dirname, limits: this.limits() }))
    try {
      const models = await this.models
      this.conversations.forEach(({ chat }) => chat.offer(models))
    } catch {
      this.models = null // the next chat asks again; the first message tells what is wrong
    }
  }

  /**
   * Where a folder really is when the owner trusts it, and else null. Claude Code asks this only in the
   * terminal, and runs the hooks of the folder.
   */
  async trusts(folder) {
    const { globalState } = this.context
    const real = await fs.realpath(folder)
    // Kept as they were when the owner said yes. A link that takes the place of one leads to no other folder.
    const trusted = globalState.get('trusted') ?? []
    const open = (vscode.workspace.workspaceFolders ?? []).map(({ uri }) => fs.realpath(uri.fsPath).catch(() => null))
    if (hub.isInside(real, [...trusted, ...(await Promise.all(open)).filter(Boolean)])) { // VS Code has asked for the open ones
      return real
    }
    const go = 'Trust this folder'
    const pressed = await vscode.window.showWarningMessage(`Do you trust everything in ${real}?`, {
      modal: true,
      detail: 'A chat in a folder uses its Claude Code settings. They can run programs without asking you.',
    }, go)
    if (pressed !== go) {
      return null
    }
    await globalState.update('trusted', [...trusted, real])
    return real
  }

  /** Whether to go on with a session, also when another window or terminal has it open. */
  async mayGoOn(session) {
    if (!session || !(await hub.isOpenElsewhere(session))) {
      return true
    }
    const go = 'Go on anyway'
    const pressed = await vscode.window.showWarningMessage('This session is open in another window or terminal.', {
      modal: true, detail: 'If two chats go on with the same session, their work can get mixed up.',
    }, go)
    return pressed === go
  }

  /** Show a chat, one after the other, so that two quick clicks do not open the same one twice. */
  start(options, panel) {
    this.starting = (this.starting ?? Promise.resolve()).catch(() => {}).then(() => this.#start(options, panel))
    return this.starting
  }

  async #start({ folder, session = null, name = null, log = null, codex = null, isAssistant = false }, panel) {
    const open = [...this.conversations].find(one => (isAssistant && one.isAssistant) || (session && one.chat.session === session))
    if (open) {
      panel?.dispose()
      open.show()
      return
    }
    if (!(await isFolder(folder))) {
      panel?.dispose()
      throw new Error(`There is no folder ${folder}.`)
    }
    log ??= await hub.findLog(session)
    const items = log ? await readHistory(log).catch(() => []) : []
    const settings = vscode.workspace.getConfiguration('agentHub')
    const limits = this.limits()
    if (!(await hub.limitAll(limits)) && !this.hasWarned) {
      this.hasWarned = true
      vscode.window.showWarningMessage('Agent Hub could not limit what all chats use together. Each chat still has its own limit.')
    }
    const chat = new Chat({
      folder, name, items, limits, session: log && hub.isSessionId(session) ? session : null, mode: settings.get('permissionMode'),
      rules: isAssistant ? hub.assistantRules(this.home) : codex ? hub.goOnRules(codex) : null,
    })
    const conversation = new Conversation(this, chat, { isAssistant, codex })
    this.conversations.add(conversation)
    conversation.show(panel)
    this.redraw()
    this.offerModels()
  }

  async openAssistant() {
    const open = this.assistant()
    if (open) {
      open.show()
      return
    }
    const folder = vscode.workspace.getConfiguration('agentHub').get('assistantFolder') || path.dirname(this.home)
    await this.start({ folder, session: this.context.globalState.get('assistant'), name: ASSISTANT, isAssistant: true })
  }

  async newAssistant() {
    const open = this.assistant()
    if (open && !open.isIdle) {
      vscode.window.showWarningMessage('The assistant is still at work. Stop it first.')
      return
    }
    open?.panel?.dispose()
    await this.context.globalState.update('assistant', undefined)
    await this.openAssistant()
  }

  async openSession({ session, project }) {
    if (session.agent === 'codex') {
      const { name, folder, log } = session
      await this.start({ folder: project.folder, name, codex: { name, folder, log } })
      return
    }
    // The worktree of a finished task may be gone. The session can go on in the project itself.
    const folder = (await isFolder(session.folder)) ? session.folder : project.folder
    await this.start({ folder, session: session.id, name: session.name, log: session.log })
  }
}

exports.activate = async context => {
  const view = new HubView(context, await hub.findHome())
  await view.watchRuns()
  view.tree = vscode.window.createTreeView('agentHub.list', { treeDataProvider: view })
  const command = (name, action) =>
    vscode.commands.registerCommand(`agentHub.${name}`, (...args) =>
      Promise.resolve(action(...args)).catch(error => vscode.window.showErrorMessage(`Agent Hub: ${error.message}`)))
  context.subscriptions.push(
    view.tree,
    view.tree.onDidChangeVisibility(({ visible }) => visible && view.refresh()),
    command('assistant', () => view.openAssistant()),
    command('newAssistant', () => view.newAssistant()),
    command('refresh', () => view.refresh()),
    command('show', ({ conversation }) => conversation.show()),
    command('newChat', ({ project }) => view.start({ folder: project.folder })),
    command('openSession', node => view.openSession(node)),
    command('openWorker', worker => view.openWorker(worker)),
    vscode.window.registerWebviewPanelSerializer('agentHub.chat', {
      // The program starts again only with the next message.
      deserializeWebviewPanel: (panel, saved) =>
        saved?.worker ? view.openWorker(saved.worker, panel) : saved?.folder ? view.start(saved, panel) : panel.dispose(),
    }),
    view,
  )
}
