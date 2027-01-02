// Agent Hub itself: the sessions and their chats, the projects, the workers, the agents and their usage.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readModels } from '../../extension/lib/chat.js'
import {
  assistantRules,
  findLog,
  goOnRules,
  isInside,
  isSessionId,
  newestClaude,
  programsWith,
  readProjects,
} from '../../extension/lib/hub.js'
import type { Agent, Ask, Files, HubState, Model, Project, Row } from '../shared/types.ts'
import type { Chat, Session } from './chat.ts'
import { ClaudeChat } from './claude.ts'
import { CodexChat } from './codex.ts'
import { ask, programsWithFile, which } from './computer.ts'
import { Helpers, SubAgent } from './helpers.ts'
import { type Limits, SLICE } from './program.ts'
import { type Settings, keep, readSettings, root, writeJson } from './settings.ts'
import { Tools } from './tools.ts'
import { keepReadings, readAntigravity, readClaude, readCodex, readings, usageOf } from './usage.ts'
import { Worker, listRuns } from './workers.ts'

const LOOK = 1000 // milliseconds between two looks at the workers and sub-agents while anything is at work
const LOOK_IDLE = 5000
const USAGE = 10 * 60 * 1000
const PROJECTS = 2 * 60 * 1000
const TOOLS = 6 * 60 * 60 * 1000
const SHOWN = 30 * 24 * 60 * 60 // seconds without use after which a session leaves the list
const SOON = 200 // changes that come together are told together
const NOTES = 50_000
const FILES = 200

/** What comes with a message: what the owner answered before it, and pictures. */
type Said = { trusts?: string; goesOn?: boolean; pictures?: string[] }
type Log = { agent: Agent; id: string; name: string | null; folder: string; log: string; last: number; in_use: boolean }
type Found = { name: string; folder: string; last: number; sessions: Log[] }

const home = path.join(import.meta.dirname, '../..') // the clone
const isFolder = (folder: string) => fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false
const now = () => Date.now() / 1000

/** The newest Claude Code of VS Code on this computer, as its extension describes itself. */
const claudeOfCode = () => {
  const found = ['.vscode-server', '.vscode'].flatMap(name => {
    const folder = path.join(os.homedir(), name, 'extensions')
    return (isFolder(folder) ? fs.readdirSync(folder) : []).flatMap(extension => {
      const version = /^anthropic\.claude-code-(\d+\.\d+\.\d+)/.exec(extension)?.[1]
      return version ? [{ extensionPath: path.join(folder, extension), packageJSON: { version } }] : []
    })
  })
  const versionOf = (one: (typeof found)[number]) => one.packageJSON.version
  return found.sort((a, b) => versionOf(a).localeCompare(versionOf(b), 'en', { numeric: true })).at(-1)
}

const ownRules = (folder: string) => `This session has a folder of its own: ${folder}
- Keep notes.md in it short and current: what was decided, what is done and what comes next. Read it first when you go on with the session, and when your context was shortened.
- Put your own scratch files there. What the owner asks for belongs in the project, unless they say otherwise. They see this folder beside the chat.`

/** Event: `changed` when something in the list is different. */
export class Hub extends EventEmitter<{ changed: [] }> {
  settings: Settings = readSettings()
  readonly chats = new Map<string, Chat>()
  /** How many windows show a session. */
  readonly watched = new Map<string, number>()
  windows = 0
  #limits: Limits | null
  #sessions = new Map<string, Session>()
  #news = new Set<string>()
  #found: Found[] | null = null
  #problem: string | null = null
  #runs: HubState['runs'] = []
  #helpers = new Map<string, Helpers>() // by session
  #tools = new Tools(() => this.change())
  #readings = readings()
  #models: Model[] = []
  #timers: (NodeJS.Timeout | undefined)[] = []
  #hasEnded = false
  #telling: NodeJS.Timeout | undefined
  #loading = new Map<string, Promise<Chat>>()
  #sending = new Map<string, Promise<unknown>>()
  /** The other programs with the same session that the owner knows of. */
  #known = new Map<string, string[]>()

  constructor({ limits }: { limits?: Limits | null } = {}) {
    super()
    const { memory, cores } = this.settings
    this.#limits = limits === undefined ? { memory, cores } : limits
  }

  /** Where a session was started that was saved without it. The log of one that only went on here is older. */
  async #origin({ id, claude, codex }: Session): Promise<Session['from']> {
    const log = codex ? null : await findLog(claude)
    const made = (file: string) => fs.statSync(file).birthtimeMs
    return log && made(log) < made(this.#folder(id)) ? 'claude' : null
  }

  /** Find the sessions, and go on with those that are at work. */
  async start() {
    const folder = path.join(root(), 'sessions')
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    for (const id of fs.readdirSync(folder)) {
      try {
        const session = JSON.parse(fs.readFileSync(path.join(folder, id, 'session.json'), 'utf8'))
        const more = { agent: 'claude', thread: null, fork: null, from: await this.#origin(session) }
        this.#sessions.set(id, { ...more, ...session })
      } catch {
        continue // nothing was sent in it
      }
      if (fs.existsSync(path.join(folder, id, 'program/process.json'))) {
        await this.chat(id).catch(error => console.error(error)) // the others still work
      }
    }
    if (this.#limits) {
      const { allMemory, allCores } = this.settings
      const all = [`MemoryMax=${allMemory}G`, `CPUQuota=${allCores * 100}%`]
      await ask(['systemctl', '--user', 'set-property', '--runtime', SLICE, ...all])
    }
  }

  /** Look at everything beside the chats, now and again. Tests leave it out. */
  watch() {
    const repeat = (time: () => number, action: () => Promise<unknown>) => {
      const index = this.#timers.length
      const go = () => {
        action()
          .catch(error => console.error(error))
          .finally(() => {
            this.#timers[index] = this.#hasEnded ? undefined : setTimeout(go, time())
          })
      }
      this.#timers.push(setTimeout(go, 0))
    }
    repeat(
      () => (this.busy > 0 || this.#runs.some(run => run.isRunning) ? LOOK : LOOK_IDLE),
      () => this.lookAtAgents(),
    )
    repeat(
      () => TOOLS,
      () => this.checkTools(),
    )
    repeat(
      () => PROJECTS,
      async () => this.windows > 0 && this.readProjects(),
    )
    repeat(
      () => USAGE,
      () => this.readUsage(),
    )
    repeat(
      () => TOOLS,
      () => this.readModels(),
    )
  }

  /** Tell the windows soon. */
  change() {
    this.#telling ??= setTimeout(() => {
      this.#telling = undefined
      this.emit('changed')
    }, SOON)
  }

  /** The sessions that are at work or wait for the owner. */
  get #busy() {
    return [...this.chats.values()].map(chat => chat.state()).filter(({ is }) => is !== 'idle')
  }

  get busy() {
    return this.#busy.length
  }

  get isAtWork() {
    return this.busy > 0 || this.#tools.list.some(tool => tool.isBusy)
  }

  /** Stop looking. What is at work goes on without Agent Hub. */
  end() {
    this.#hasEnded = true // also for the looks that are not done yet
    this.#timers.forEach(clearTimeout)
    clearTimeout(this.#telling)
    this.chats.forEach(chat => chat.leave())
  }

  state(): HubState {
    const assistant = this.settings.assistant ? this.#sessions.get(this.settings.assistant) : undefined
    return {
      assistant: assistant ? this.#row(assistant) : null,
      projects: this.#found ? this.#projects(this.#found) : null,
      problem: this.#problem,
      runs: this.#runs.map(run => ({ ...run, session: run.session && this.#withLog(run.session) })),
      tools: this.#tools.list,
      usage: usageOf(this.#readings),
    }
  }

  #row(session: Session): Row {
    const { id, agent, from, name, folder, last } = session
    const is = this.chats.get(id)?.state().is ?? null
    const helpers = this.#helpers.get(id)?.list ?? []
    const hasNews = this.#news.has(id)
    return { id, log: null, from, agent, name, folder, last, isInUse: false, is, hasNews, helpers }
  }

  /** The session that goes on with one of Claude Code. */
  #withLog(claude: string) {
    return [...this.#sessions.values()].find(one => one.claude === claude)?.id ?? null
  }

  /** The projects, latest first, with the folders in which a session was only started here. */
  #projects(found: Found[]) {
    // A session can have gone on in a terminal, and is then listed where that was.
    const logs = new Map(found.flatMap(({ sessions }) => sessions.map(({ id, last }) => [id, last])))
    const mine = [...this.#sessions.values()].filter(one => !one.isAssistant).map(({ project }) => project)
    const others = [...new Set(mine)].filter(folder => !found.some(one => one.folder === folder) && isFolder(folder))
    const more = others.map(folder => ({ name: path.basename(folder), folder, last: 0, sessions: [] }))
    return [...found, ...more]
      .map(project => this.#project(project, logs))
      .filter(({ last }) => last > 0)
      .sort((a, b) => b.last - a.last)
  }

  #project({ name, folder, last, sessions }: Found, logs: Map<string, number>): Project {
    const all = [...this.#sessions.values()]
    const own = all
      .filter(one => one.project === folder && !one.isAssistant)
      .map(one => ({ ...this.#row(one), last: Math.max(one.last, logs.get(one.claude ?? one.thread?.id ?? '') ?? 0) }))
      .filter(one => one.last > now() - SHOWN)
    const others = sessions
      .filter(({ id }) => !all.some(one => id === (one.claude ?? one.thread?.id)))
      .map(({ agent, id, in_use: isInUse, ...log }): Row => {
        const { name: title, folder: place, last: used } = log
        const row = { id: null, log: id, from: agent, agent, name: title, folder: place, last: used, isInUse }
        return { ...row, is: null, hasNews: false, helpers: [] }
      })
    const shown = [...own, ...others].sort((a, b) => b.last - a.last)
    return { name, folder, last: Math.max(last, shown[0]?.last ?? 0), sessions: shown }
  }

  async readProjects() {
    try {
      this.#found = await readProjects(home)
      this.#problem = null
    } catch (error) {
      this.#problem = (error as Error).message
    }
    this.change()
  }

  /** Look at the agents that the sessions started. */
  async lookAtAgents() {
    const all = () => JSON.stringify([this.#runs, [...this.#helpers.values()].map(({ list }) => list)])
    const before = all()
    const [runs] = await Promise.all([listRuns(), ...[...this.#helpers.values()].map(one => one.look())])
    this.#runs = runs
    if (all() !== before) {
      this.change()
    }
  }

  async readUsage() {
    const [codex, agy] = [which('codex'), which('agy')]
    const read = await Promise.allSettled([
      this.#claude().then(readClaude),
      ...(codex ? [readCodex(codex)] : []),
      ...(agy ? [readAntigravity(agy)] : []),
    ])
    this.#readings.push(...read.flatMap(one => (one.status === 'fulfilled' ? one.value : [])))
    keepReadings(this.#readings)
    this.change()
  }

  /** The models for the menus of the chats that have not started yet. */
  async readModels() {
    const [claude] = await this.#claude()
    this.#models = await readModels({ claude, folder: os.homedir(), limits: { memory: 2, cores: 2 } })
    this.chats.forEach(chat => chat.session.agent === 'claude' && chat.offer(this.#models))
  }

  checkTools() {
    return this.#tools.check()
  }

  /** Do what the button of an agent says, unless the agent is at work. */
  async pressTool(id: string) {
    const isWorking = this.#runs.some(run => run.isRunning && run.parts.some(part => part.agent === id))
    if (isWorking || this.#busy.some(({ agent }) => agent === id)) {
      throw new Error('It is at work. Try again when it is done.')
    }
    this.chats.forEach(chat => chat.session.agent === id && chat.close()) // the next message starts the new version
    await this.#tools.press(id)
  }

  /** The command that starts Claude Code. It can change at any time, when one of them is updated. */
  async #claude(): Promise<string[]> {
    return [this.settings.claude || (await newestClaude(claudeOfCode(), which('claude') ?? 'claude'))]
  }

  async #codex(): Promise<string[]> {
    const codex = which('codex')
    if (!codex) {
      throw new Error('Codex is not installed.')
    }
    return [codex]
  }

  #folder(id: string) {
    return path.join(root(), 'sessions', id)
  }

  /** The chat of a session. */
  chat(id: string) {
    const loading = this.#loading.get(id) ?? this.#load(id)
    this.#loading.set(id, loading)
    loading.catch(() => this.#loading.delete(id)) // the next time can go better
    return loading
  }

  async #load(id: string) {
    const session = this.#sessions.get(id)
    if (!session) {
      throw new Error('There is no such session.')
    }
    const rules = () => {
      const { isAssistant, codex } = session
      const lead = isAssistant ? assistantRules(home) : codex ? goOnRules(codex) : ''
      return [lead, ownRules(path.join(this.#folder(id), 'files'))].filter(Boolean).join('\n\n')
    }
    const options = { session, home: this.#folder(id), rules, limits: this.#limits }
    const isCodex = session.agent === 'codex'
    const chat: Chat = isCodex
      ? new CodexChat({ ...options, command: () => this.#codex() })
      : new ClaudeChat({ ...options, command: () => this.#claude() })
    const started = fs.statSync(path.join(this.#folder(id), 'program/process.json'), { throwIfNoEntry: false })
    const isResumed = chat.resume()
    await chat.load(started?.mtimeMs)
    if (isResumed) {
      this.#save(session) // it may have learned what the last Agent Hub did not hear any more
    }
    if (!isCodex) {
      chat.offer(this.#models)
    }
    let before = chat.state().is
    chat.on('state', () => {
      const { is } = chat.state()
      if (is !== before && (is === 'idle' || is === 'waiting') && !this.watched.get(id)) {
        this.#news.add(id)
      }
      before = is
      if (this.#sessions.has(id) && fs.existsSync(this.#folder(id))) {
        this.#save(session)
      }
      this.change()
    })
    this.chats.set(id, chat)
    const helpers = new Helpers(chat)
    await helpers.look().catch(() => {}) // the next look comes soon
    this.#helpers.set(id, helpers)
    return chat
  }

  #save(session: Session) {
    writeJson(path.join(this.#folder(session.id), 'session.json'), session)
  }

  /** A window shows a session, or no longer does. */
  seen(id: string, by: 1 | -1) {
    this.watched.set(id, (this.watched.get(id) ?? 0) + by)
    if (this.#news.delete(id)) {
      this.change()
    }
  }

  /** A session of the owner's own: a new one, or one to go on with an earlier session. */
  #make(fields: Pick<Session, 'folder' | 'project'> & Partial<Session>) {
    if (!isFolder(fields.folder)) {
      throw new Error(`There is no folder ${fields.folder}.`)
    }
    const session: Session = {
      ...{ id: randomUUID(), agent: 'claude', claude: null, thread: null, name: null, mode: this.settings.mode },
      ...{ model: null, from: null, fork: null, codex: null, isAssistant: false, last: now() },
      ...fields,
    }
    this.#sessions.set(session.id, session)
    this.change()
    return session.id
  }

  /** A new session in a project, or in any other folder that the owner names. */
  newSession(name: string) {
    const folder = path.resolve(os.homedir(), name.trim().replace(/^~(?=\/|$)/, os.homedir()))
    return this.#make({ folder, project: folder })
  }

  /** Open a session from the logs. It stays one of the program in which it was started. */
  openLog(project: string, log: string) {
    const found = this.#found?.find(one => one.folder === project)?.sessions.find(one => one.id === log)
    if (!found) {
      throw new Error('This session is no longer in the list.')
    }
    const { agent, id, name, folder, last } = found
    const old = [...this.#sessions.values()].find(one => id === (one.claude ?? one.thread?.id))
    if (old) {
      return old.id
    }
    // The worktree of a finished task may be gone. The session can go on in the project itself.
    const all = { agent, from: agent, folder: isFolder(folder) ? folder : project, project, name, last }
    return agent === 'codex'
      ? this.#make({ ...all, thread: { id, log: found.log }, mode: this.settings.mode === 'auto' ? 'auto' : 'manual' })
      : this.#make({ ...all, claude: isSessionId(id) ? id : null })
  }

  /** A new session of Agent Hub that knows what was said in one of another program. That one stays as it is. */
  continueHere(id: string) {
    const { from, folder, project, name, claude, thread } = this.#sessions.get(id) ?? {}
    if (!from || !folder || !project) {
      throw new Error('Only a session of Claude Code or Codex can be continued as one of Agent Hub.')
    }
    const isIt = (one: Session) => (thread ? one.codex?.log === thread.log : claude !== null && one.fork === claude)
    const unused = [...this.#sessions.values()].find(one => isIt(one) && !fs.existsSync(this.#folder(one.id)))
    const before = thread ? { codex: { name: name ?? null, folder, log: thread.log } } : { fork: claude }
    return unused?.id ?? this.#make({ folder, project, name, ...before })
  }

  openAssistant(isNew: boolean) {
    const { assistant, assistantFolder } = this.settings
    if (assistant && this.#sessions.has(assistant) && !isNew) {
      return assistant
    }
    if (assistant && (this.chats.get(assistant)?.state().is ?? 'idle') !== 'idle') {
      throw new Error('The assistant is still at work. Stop it first.')
    }
    const folder = assistantFolder || path.dirname(this.#mainClone())
    const id = this.#make({ folder, project: folder, name: 'Assistant', isAssistant: true })
    this.#keep({ assistant: id })
    return id
  }

  /** The clone itself, also when Agent Hub runs from one of its worktrees. */
  #mainClone() {
    const link = path.join(home, '.git')
    const worktree =
      fs.statSync(link).isFile() && /gitdir: (.+)\/\.git\/worktrees\//.exec(fs.readFileSync(link, 'utf8'))
    return worktree ? worktree[1] : home
  }

  #keep(change: Partial<Settings>) {
    Object.assign(this.settings, change)
    keep(change)
  }

  /** Send a message, or say what the owner has to answer first. Messages go out in the order they came. */
  send(id: string, text: string, said: Said) {
    const sent = (this.#sending.get(id) ?? Promise.resolve()).then(() => this.#send(id, text, said))
    this.#sending.set(
      id,
      sent.catch(() => {}),
    )
    return sent
  }

  async #send(id: string, text: string, { trusts, goesOn = false, pictures }: Said): Promise<Ask | null> {
    const chat = await this.chat(id)
    const { session } = chat
    if (!chat.isRunning) {
      const folder = fs.realpathSync(session.folder)
      if (trusts === folder) {
        this.#keep({ trusted: [...new Set([...this.settings.trusted, folder])] })
      }
      if (!this.#trusts(folder)) {
        return { ask: 'trust', folder }
      }
      session.folder = folder // not the name it was opened by, which can lead somewhere else since the question
    }
    const { claude, thread } = session
    const own = path.join(this.#folder(id), 'program')
    const others: string[] = thread ? programsWithFile(thread.log, own) : claude ? await programsWith(claude) : []
    if (!goesOn && others.some(one => !this.#known.get(id)?.includes(one))) {
      return { ask: 'elsewhere' }
    }
    this.#known.set(id, others)
    session.last = now()
    fs.mkdirSync(this.#folder(id), { recursive: true, mode: 0o700 })
    this.#save(session)
    await chat.send(text, pictures)
    return null
  }

  /** Whether the owner trusts a folder: they said so here, or in Claude Code's own question. */
  #trusts(folder: string) {
    let claude: string[] = []
    try {
      const { projects } = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8'))
      claude = Object.keys(projects).filter(one => projects[one].hasTrustDialogAccepted)
    } catch {
      // It has not run yet.
    }
    return isInside(folder, [...this.settings.trusted, ...claude.filter(one => one !== os.homedir() && one !== '/')])
  }

  /** What the agent keeps in the folder of its session. */
  files(id: string): Files {
    const folder = path.join(this.#folder(id), 'files')
    const all = isFolder(folder) ? fs.readdirSync(folder, { recursive: true, withFileTypes: true }) : []
    const files = all
      .filter(entry => entry.isFile())
      .map(entry => path.join(entry.parentPath, entry.name))
      .slice(0, FILES)
      .map(file => ({
        name: path.relative(folder, file),
        size: fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0,
      }))
    const notes = files.some(({ name }) => name === 'notes.md')
      ? fs.readFileSync(path.join(folder, 'notes.md'), 'utf8')
      : ''
    return { folder, notes: notes.slice(0, NOTES), files: files.filter(({ name }) => name !== 'notes.md') }
  }

  worker(run: string, part: string) {
    return Worker.find(run, part)
  }

  /** A sub-agent of a session, or null when there is no such one. */
  async subAgent(id: string, name: string) {
    const { session } = await this.chat(id)
    return SubAgent.find(this.#helpers.get(id)!, name, session.folder)
  }
}
