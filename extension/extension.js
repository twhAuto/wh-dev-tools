'use strict'
const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const vscode = require('vscode')

const { Chat } = require('./lib/chat')
const { readHistory } = require('./lib/history')
const hub = require('./lib/hub')

const ASSISTANT = 'Assistant'
const FLUSH = 50 // milliseconds between updates of the page while an answer streams in

/** A chat and the tab that shows it. The tab can be closed while the chat goes on working. */
class Conversation {
  constructor(hubView, chat, isAssistant) {
    Object.assign(this, { hubView, chat, isAssistant, panel: null, wasWaiting: false })
    this.dirty = new Map()
    chat.on('item', item => {
      this.dirty.set(item.id, item)
      this.timer ??= setTimeout(() => this.flush(), FLUSH)
    })
    chat.on('state', () => this.changed())
  }

  flush() {
    clearTimeout(this.timer)
    this.timer = undefined
    const items = [...this.dirty.values()]
    this.dirty.clear()
    this.panel?.webview.postMessage({ type: 'items', items })
  }

  /** What the page keeps so that the tab can come back after VS Code was restarted. */
  saved() {
    const { session, folder, name } = this.chat
    return { session, folder, name, isAssistant: this.isAssistant }
  }

  changed() {
    const state = this.chat.state()
    this.flush()
    this.panel?.webview.postMessage({ type: 'state', state, saved: this.saved() })
    if (this.panel) {
      this.panel.title = state.name ?? 'New chat'
    }
    if (this.isAssistant && this.chat.session) {
      this.hubView.context.globalState.update('assistant', this.chat.session)
    }
    const isWaiting = state.is === 'waiting'
    if (isWaiting && !this.wasWaiting && !this.panel?.active) {
      vscode.window.showInformationMessage(`${state.name ?? 'A chat'} needs your answer.`, 'Open').then(pressed => pressed && this.show())
    }
    this.wasWaiting = isWaiting
    if (!this.panel && state.is === 'idle') {
      this.hubView.forget(this)
    }
    this.hubView.redraw()
  }

  show(panel) {
    if (this.panel) {
      this.panel.reveal()
      return
    }
    this.panel = panel ?? vscode.window.createWebviewPanel('agentHub.chat', this.chat.name ?? 'New chat', vscode.ViewColumn.Active)
    const { webview } = this.panel
    const media = vscode.Uri.joinPath(this.hubView.context.extensionUri, 'media')
    webview.options = { enableScripts: true, localResourceRoots: [media] }
    this.panel.iconPath = vscode.Uri.joinPath(media, 'icon.svg')
    webview.onDidReceiveMessage(message => this.received(message))
    webview.html = page(webview, media)
    this.panel.onDidDispose(() => {
      this.panel = null
      if (this.chat.state().is === 'idle') {
        this.hubView.forget(this)
      }
    })
  }

  received(message) {
    const { chat } = this
    switch (message.type) {
      case 'ready':
        this.dirty.clear()
        this.panel?.webview.postMessage({ type: 'all', items: chat.items.list, state: chat.state(), saved: this.saved() })
        break
      case 'send':
        chat.send(message.text)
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
      case 'link':
        openLink(message.href, chat.folder).catch(error => vscode.window.showWarningMessage(error.message))
        break
    }
  }
}

const page = (webview, media) => {
  const nonce = crypto.randomBytes(16).toString('hex')
  const at = name => webview.asWebviewUri(vscode.Uri.joinPath(media, name))
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="${at('view.css')}">
<title>Agent Hub</title>
</head>
<body>
<script nonce="${nonce}" src="${at('markdown.js')}"></script>
<script nonce="${nonce}" src="${at('view.js')}"></script>
</body>
</html>`
}

/** Open a link of an answer: a web page in the browser, or a file in the editor. */
const openLink = async (href, folder) => {
  if (/^https?:\/\//i.test(href)) {
    await vscode.env.openExternal(vscode.Uri.parse(href, true))
    return
  }
  const [, name, line] = /^(?:file:\/\/)?(.*?)(?:(?:#L|:)(\d+).*)?$/.exec(decodeURI(href))
  const file = path.resolve(folder, name.replace(/^~(?=\/)/, os.homedir()))
  if (!(await fs.stat(file).catch(() => null))?.isFile()) {
    throw new Error(`There is no file ${file}.`)
  }
  const start = new vscode.Position(Math.max(0, Number(line ?? 1) - 1), 0)
  await vscode.window.showTextDocument(vscode.Uri.file(file), {
    selection: new vscode.Range(start, start), viewColumn: vscode.ViewColumn.Beside,
  })
}

const isFolder = async folder => Boolean((await fs.stat(folder).catch(() => null))?.isDirectory())

const ICONS = { working: 'loading~spin', waiting: 'bell-dot', idle: 'comment' }
const AGENTS = { claude: 'Claude', codex: 'Codex' }

const age = last => {
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - last) / 60))
  return minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`
}

/** The list in the side bar: the assistant, the open chats, and the projects with their sessions. */
class HubView {
  #changed = new vscode.EventEmitter()
  onDidChangeTreeData = this.#changed.event
  conversations = new Set()
  projects = null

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

  async refresh() {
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
      return node.kind === 'project' ? node.project.sessions.map(session => ({ kind: 'session', session, project: node.project })) : []
    }
    if (!this.projects && !this.problem) {
      await this.refresh()
    }
    return [
      { kind: 'assistant' },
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

  forget(conversation) {
    conversation.chat.close()
    this.conversations.delete(conversation)
    this.redraw()
  }

  /** Show a chat, one after the other, so that two quick clicks do not open the same one twice. */
  start(options, panel) {
    this.starting = (this.starting ?? Promise.resolve()).catch(() => {}).then(() => this.#start(options, panel))
    return this.starting
  }

  async #start({ folder, session = null, name = null, log = null, rules = null, isAssistant = false }, panel) {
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
    const limits = { memory: settings.get('memory'), cores: settings.get('cores') }
    await hub.limitAll(limits)
    const chat = new Chat({
      folder, name, items, limits, session: log && hub.isSessionId(session) ? session : null, mode: settings.get('permissionMode'), claude: settings.get('claude'),
      rules: isAssistant ? hub.assistantRules(this.home) : rules,
    })
    const conversation = new Conversation(this, chat, isAssistant)
    this.conversations.add(conversation)
    conversation.show(panel)
    this.redraw()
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
    if (open?.chat.state().is !== 'idle' && open) {
      vscode.window.showWarningMessage('The assistant is still at work. Stop it first.')
      return
    }
    open?.panel?.dispose()
    await this.context.globalState.update('assistant', undefined)
    await this.openAssistant()
  }

  async openSession({ session, project }) {
    if (session.agent === 'codex') {
      await this.start({ folder: project.folder, name: session.name, rules: hub.goOnRules(session) })
      return
    }
    const isOurs = [...this.conversations].some(({ chat }) => chat.session === session.id)
    if (session.in_use && !isOurs) {
      const go = 'Open anyway'
      const pressed = await vscode.window.showWarningMessage(
        'This session was used a moment ago, perhaps in another window.',
        { modal: true, detail: 'If two chats go on with the same session, their work can get mixed up.' }, go)
      if (pressed !== go) {
        return
      }
    }
    // The worktree of a finished task may be gone. The session can go on in the project itself.
    const folder = (await isFolder(session.folder)) ? session.folder : project.folder
    await this.start({ folder, session: session.id, name: session.name, log: session.log })
  }
}

exports.activate = async context => {
  const view = new HubView(context, await hub.findHome())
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
    vscode.window.registerWebviewPanelSerializer('agentHub.chat', {
      // The program starts again only with the next message.
      deserializeWebviewPanel: (panel, saved) => (saved?.folder ? view.start(saved, panel) : panel.dispose()),
    }),
    { dispose: () => view.conversations.forEach(({ chat }) => chat.close()) },
  )
}
