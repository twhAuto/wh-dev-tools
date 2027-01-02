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
import { withFiles } from '../shared/attached.ts'
import { modeFor } from '../shared/modes.ts'
import type {
  Agent,
  Ask,
  Backlog,
  Files,
  From,
  HubState,
  Item,
  Model,
  Needs,
  Project,
  Pulls,
  Row,
  Tickets,
} from '../shared/types.ts'
import { AcpChat, readAntigravityModels, readGrokModels } from './acp.ts'
import { Attached } from './attached.ts'
import { type Chat, type Options, type Session, copied } from './chat.ts'
import { ClaudeChat } from './claude.ts'
import { CodexChat, readCodexModels } from './codex.ts'
import { ask, programsWithFile, which } from './computer.ts'
import { lookElsewhere } from './elsewhere.ts'
import { placeOf, readPlace } from './files.ts'
import { readPulls } from './github.ts'
import { Helpers, SubAgent } from './helpers.ts'
import { forgetPictures } from './pictures.ts'
import { type Limits, SLICE } from './program.ts'
import { type Search, mainFolderOf, outermost, projectOf, search } from './projects.ts'
import { NotReady } from './services.ts'
import { type Settings, keep, readSettings, root, writeJson, writeWhole } from './settings.ts'
import { readBacklogs, readTickets } from './tickets.ts'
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
const ASSISTANT = 'assistant' // the folder in which the assistant works, beside the sessions
const NO_PROJECT = 'This project is no longer in the list.'

/** What comes with a message: what the owner answered before it, pictures, and other files in base64. */
type Said = { trusts?: string; goesOn?: boolean; pictures?: string[]; files?: { name: string; data: string }[] }
type Log = { agent: From; id: string; name: string | null; folder: string; log: string; last: number }
/** The sessions that were started in a repository, or in a folder that is in none. */
type Found = { folder: string; sessions: Log[] }

const home = path.join(import.meta.dirname, '../..') // the clone
const isFolder = (folder: string) => fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false
const now = () => Date.now() / 1000
/** The name that the agent gave a session, or nothing before its first message. */
const logOf = ({ claude, thread }: Session) => claude ?? thread?.id ?? ''
/** The name that a session keeps. One from a log has no other before its first message from here. */
const nameOf = ({ id, from, claude, thread }: Session) => (from && (claude ?? thread?.id)) || id

const MODELS: Record<Agent, (command: string) => Promise<Model[]>> = {
  claude: claude => readModels({ claude, folder: os.homedir(), limits: { memory: 2, cores: 2 } }),
  codex: codex => readCodexModels([codex]),
  antigravity: readAntigravityModels,
  grok: readGrokModels,
}
const COMMANDS = { codex: 'codex', antigravity: 'agy', grok: 'grok' }
const NAMES: Record<Agent, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', grok: 'Grok' }

/** A chat as text, for an agent that cannot open it itself. */
const inWords = (items: Item[]) =>
  items
    .flatMap(item => {
      switch (item.kind) {
        case 'you':
          return [`## The owner\n\n${item.text}`]
        case 'text':
          return [`## The agent\n\n${item.text}`]
        case 'tool':
          return [`- ${item.tool}, ${item.state}: ${item.about}`]
        case 'note':
          return [`- ${item.text}`]
        default:
          return []
      }
    })
    .join('\n\n')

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

const projectRules = (roots: string[]) =>
  roots.length > 0
    ? `The owner's projects. Repositories are in them, up to five levels below:\n${roots.map(one => `- ${one}`).join('\n')}`
    : 'The owner has added no project to Agent Hub yet.'

const ownRules = (folder: string) => `This session has a folder of its own: ${folder}
- Keep notes.md in it short and current: what was decided, what is done and what comes next. Read it first when you go on with the session, and when your context was shortened.
- Put your own scratch files there. What the owner asks for belongs in the project, unless they say otherwise. They see this folder beside the chat.
- To show the owner a picture in the chat, write ![what it shows](/full/path/to/the/file.png). It can be a PNG, JPEG, GIF or WebP file on this computer.`

/** Event: `changed` when something in the list is different. */
export class Hub extends EventEmitter<{ changed: []; replaced: [old: string, made: string] }> {
  settings: Settings = readSettings()
  readonly chats = new Map<string, Chat>()
  /** How many windows show a session. */
  readonly watched = new Map<string, number>()
  windows = 0
  #limits: Limits | null
  #sessions = new Map<string, Session>()
  #news = new Set<string>()
  #found: Found[] | null = null
  /** What is in the projects, by the folder that the owner added. */
  #searched = new Map<string, Search>()
  #searching = new Map<string, Promise<void>>()
  #lastSearch = 0
  #problem: string | null = null
  #runs: HubState['runs'] = []
  #helpers = new Map<string, Helpers>() // by session
  #elsewhere: Awaited<ReturnType<typeof lookElsewhere>> = new Map() // by the name of the log
  #tools = new Tools(
    () => this.change(),
    id => Object.hasOwn(NAMES, id) && this.readModels([id as Agent]),
  )
  #backlogs: Backlog[] = []
  #readings = readings()
  #models: HubState['models'] = {}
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
  async #origin({ id, claude }: Session): Promise<Session['from']> {
    const log = await findLog(claude)
    const made = (file: string) => fs.statSync(file).birthtimeMs
    return log && made(log) < made(this.#folder(id)) ? 'claude' : null
  }

  /** A session that was saved with only its worktree is told the repository, as long as that can be found out. */
  #keepRepository(session: Session) {
    const project = mainFolderOf(session.project)
    if (project !== session.project) {
      session.project = project
      this.#save(session)
    }
  }

  /** Find the sessions, and go on with those that are at work. */
  async start() {
    forgetPictures() // of one that ended without a word
    const folder = path.join(root(), 'sessions')
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    for (const id of fs.readdirSync(folder)) {
      try {
        const session = JSON.parse(fs.readFileSync(path.join(folder, id, 'session.json'), 'utf8'))
        const more = { agent: 'claude', thread: null, before: null, from: await this.#origin(session) }
        this.#sessions.set(id, { ...more, ...session })
        this.#keepRepository(this.#sessions.get(id)!)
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
      () => LOOK_IDLE,
      async () => this.windows > 0 && this.lookElsewhere(),
    )
    repeat(
      () => TOOLS,
      () => this.checkTools(),
    )
    repeat(
      () => PROJECTS,
      async () => this.windows > 0 && this.readProjects(true),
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
    forgetPictures()
  }

  state(): HubState {
    const assistant = this.settings.assistant ? this.#sessions.get(this.settings.assistant) : undefined
    return {
      assistant: assistant ? this.#row(assistant) : null,
      ...(this.#found ? this.#sorted(this.#found) : { projects: null, others: [], suggested: [] }),
      problem: this.#problem,
      runs: this.#runs.map(run => ({ ...run, session: run.session && this.#withLog(run.session) })),
      tools: this.#tools.list,
      usage: usageOf(this.#readings),
      models: this.#models,
    }
  }

  #row(session: Session): Row {
    const { id, agent, from, name, folder, last } = session
    const is = this.chats.get(id)?.state().is ?? null
    const helpers = this.#helpers.get(id)?.list ?? []
    const hasNews = this.#news.has(id)
    const elsewhere = is && is !== 'idle' ? null : (this.#elsewhere.get(logOf(session)) ?? null)
    return { id, log: null, from, agent, name, folder, last, is, elsewhere, hasNews, helpers }
  }

  /** The session that started a split task, which the task runner knows by the name that its agent gave it. */
  #withLog(name: string) {
    return [...this.#sessions.values()].find(one => one.claude === name || one.id === name)?.id ?? null
  }

  /** The folders of the projects: each one that the owner added, and the repositories in it. */
  #folders() {
    const { roots } = this.settings
    return roots.flatMap(root => {
      const { repositories = [], problem = null } = this.#searched.get(root) ?? {}
      // One that the owner added as well, or that is in a smaller one they added, belongs there.
      const inside = repositories.filter(one => !roots.includes(one) && projectOf(one, one, roots) === root)
      return [{ folder: root, root: null, problem }, ...inside.map(folder => ({ folder, root, problem: null }))]
    })
  }

  /** Every session but those of the assistant, latest first, with the repository in which it was started. */
  #rows(found: Found[]): { row: Row; repository: string; name: string }[] {
    const all = [...this.#sessions.values()]
    // A session can have gone on in a terminal.
    const logs = new Map(found.flatMap(({ sessions }) => sessions.map(({ id, last }) => [id, last])))
    const own = all
      .filter(one => !one.isAssistant)
      .map(one => {
        const last = Math.max(one.last, logs.get(logOf(one)) ?? 0)
        return { row: { ...this.#row(one), last }, repository: one.project, name: nameOf(one) }
      })
      .filter(({ row }) => row.last > now() - SHOWN)
    const known = new Set(all.map(one => one.claude ?? one.thread?.id))
    const others = found.flatMap(({ folder: repository, sessions }) =>
      sessions
        .filter(({ id }) => !known.has(id))
        .map(({ agent, id, name, folder, last }) => {
          const elsewhere = this.#elsewhere.get(id) ?? null
          const row = { id: null, log: id, from: agent, agent, name, folder, last, elsewhere }
          return { row: { ...row, is: null, hasNews: false, helpers: [] }, repository, name: id }
        }),
    )
    return [...own, ...others].sort((a, b) => b.row.last - a.row.last)
  }

  /** The projects with their sessions, latest first, and the sessions that are in none. */
  #sorted(found: Found[]): Pick<HubState, 'projects' | 'others' | 'suggested'> {
    const all = this.#folders()
    const folders = all.map(({ folder }) => folder)
    const inWorktrees = folders.filter(folder => this.#searched.get(folder)?.isInWorktree)
    const placed = this.#rows(found).map(one => {
      const moved = this.settings.moved[one.name]
      const place = folders.includes(moved) ? moved : projectOf(one.row.folder, one.repository, folders, inWorktrees)
      return { ...one, place }
    })
    const projects = all.map(({ folder, ...project }): Project => {
      const sessions = placed.filter(({ place }) => place === folder).map(({ row }) => row)
      const [name, ...around] = folder.split(path.sep).reverse()
      const hasTwin = folders.some(other => other !== folder && path.basename(other) === name)
      const last = sessions[0]?.last ?? 0
      return { name: hasTwin ? `${around[0]}/${name}` : name || folder, folder, ...project, last, sessions }
    })
    const others = placed.filter(({ place }) => place === null)
    const places = [...new Set(others.map(({ repository }) => repository))]
    const isNarrow = (folder: string) => !isInside(os.homedir(), [folder]) && isFolder(folder)
    return {
      projects: projects.sort((a, b) => b.last - a.last || a.name.localeCompare(b.name)),
      others: others.map(({ row }) => row),
      suggested: outermost(places.filter(isNarrow)),
    }
  }

  /** Look for the sessions in the logs, and for the repositories in the projects unless that was done just now. */
  async readProjects(isAsked = false) {
    const isDue = isAsked || Date.now() - this.#lastSearch > PROJECTS
    const all = isDue ? this.settings.roots.map(root => this.#search(root)) : []
    this.#lastSearch = isDue ? Date.now() : this.#lastSearch
    try {
      this.#found = await readProjects(home)
      this.#problem = null
    } catch (error) {
      this.#problem = (error as Error).message
      this.#found ??= [] // the projects can be shown without them
    }
    await Promise.all([...all, this.lookElsewhere().catch(error => console.error(error))])
    this.change()
  }

  /** Search a project, once at a time. */
  #search(root: string) {
    const searching =
      this.#searching.get(root) ??
      search(root)
        .then(found => void this.#searched.set(root, found))
        .finally(() => this.#searching.delete(root))
    this.#searching.set(root, searching)
    return searching
  }

  /** Add a folder as a project. Nothing in it is changed. */
  async addProject(name: string) {
    const folder = path.resolve(os.homedir(), name.trim().replace(/^~(?=\/|$)/, os.homedir()))
    if (!isFolder(folder)) {
      throw new Error(`There is no folder ${folder}.`)
    }
    const root = fs.realpathSync(folder) // as the agents write it in their logs
    await this.#search(root)
    this.#keep({ roots: [...new Set([...this.settings.roots, root])] })
    this.change()
  }

  /** Take a project out of the list. Its folder and its sessions stay. */
  removeProject(folder: string) {
    this.#keep({ roots: this.settings.roots.filter(root => root !== folder) })
    this.change()
  }

  /** List a session under another project. Its folder and its log stay where they are. */
  moveSession(id: string, project: string) {
    const session = this.#sessions.get(id)
    if (!session || session.isAssistant) {
      throw new Error('There is no such session.')
    }
    if (!this.#folders().some(({ folder }) => folder === project)) {
      throw new Error(NO_PROJECT)
    }
    this.#keep({ moved: { ...this.settings.moved, [nameOf(session)]: project } })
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

  /** Look at what other programs do with the sessions in the list. */
  async lookElsewhere() {
    const mine = [...this.#sessions.values()].flatMap(({ id, thread }) =>
      thread?.log ? [{ id: thread.id, log: thread.log, own: path.join(this.#folder(id), 'program') }] : [],
    )
    const known = new Set(mine.map(({ id }) => id))
    const others = (this.#found ?? [])
      .flatMap(({ sessions }) => sessions)
      .filter(({ agent, id }) => agent === 'codex' && !known.has(id))
    const before = JSON.stringify([...this.#elsewhere])
    this.#elsewhere = await lookElsewhere([...mine, ...others.map(({ id, log }) => ({ id, log, own: '' }))])
    if (JSON.stringify([...this.#elsewhere]) !== before) {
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

  /** The models for the menus. No model is asked for this. */
  async readModels(agents = Object.keys(NAMES) as Agent[]) {
    const read = async (agent: Agent) => {
      const [command] = await this.#command(agent)
      const models = await MODELS[agent](command)
      this.#models = { ...this.#models, [agent]: models }
      this.chats.forEach(chat => chat.session.agent === agent && chat.offer(models))
      this.change()
    }
    const isHere = (agent: Agent) => agent === 'claude' || which(COMMANDS[agent]) !== null
    const done = await Promise.allSettled(agents.filter(isHere).map(read))
    done.forEach(one => one.status === 'rejected' && console.error(one.reason))
  }

  /** What a service says, or that the owner has to set it up first. */
  async #ask<T>(question: Promise<T>): Promise<T | Needs> {
    try {
      return await question
    } catch (error) {
      if (!(error instanceof NotReady)) {
        throw error
      }
      const { service } = error
      const tool = this.#tools.list.find(({ id }) => id === service)
      if (tool?.version && tool.isSignedIn !== false) {
        this.#tools.check(service) // it was there the last time, and the button has to follow
      }
      return { needs: service }
    }
  }

  /** A project in the list, and the repositories in it. Programs run in them, so it cannot be just any folder. */
  #listed(name: string) {
    const all = this.state().projects ?? []
    const project = all.find(({ folder }) => folder === name)
    if (!project) {
      throw new Error(NO_PROJECT)
    }
    return [project, ...all.filter(({ root }) => root === name)]
  }

  /** The path of a file or folder in a project. Its name starts from the folder of the project. */
  #pathIn(project: string, name: string) {
    if (!this.#folders().some(({ folder }) => folder === project)) {
      throw new Error(NO_PROJECT)
    }
    return path.join(project, name)
  }

  /** Where a file of a project is. It counts where the projects were when the owner added them. */
  async placeIn(project: string, name: string) {
    return placeOf(this.#pathIn(project, name), this.settings.roots)
  }

  /** What is in a file or folder of a project, unless it still is what the page knows. */
  async readIn(project: string, name: string, known: unknown) {
    return readPlace(this.#pathIn(project, name), this.settings.roots, known)
  }

  /** The open pull requests of a project and of the repositories in it. */
  pulls(project: string): Promise<Pulls | Needs> {
    return this.#ask(readPulls(this.#listed(project).map(({ folder }) => folder)))
  }

  /** The open tickets of a project and of the repositories in it, from where the owner said that they are. */
  async tickets(project: string): Promise<Tickets | Needs> {
    const { backlogs } = this.settings
    const [{ folder: own }, ...repositories] = this.#listed(project)
    const backlog = backlogs[own] ?? null
    const others = repositories.flatMap(({ name, folder }) =>
      backlogs[folder] ? [{ name, backlog: backlogs[folder] }] : [],
    )
    return this.#ask(readTickets(backlog, others).then(lists => ({ backlog, lists })))
  }

  /** Every backlog that the owner can pick for a project. */
  backlogs(): Promise<{ backlogs: Backlog[] } | Needs> {
    return this.#ask(
      readBacklogs().then(backlogs => {
        this.#backlogs = backlogs
        return { backlogs }
      }),
    )
  }

  /** Remember where the tickets of a project are, or that it has none. */
  setBacklog(project: string, id: string | null) {
    const [{ folder }] = this.#listed(project)
    const { [folder]: _, ...others } = this.settings.backlogs
    const backlog = this.#backlogs.find(one => one.id === id)
    if (id && !backlog) {
      throw new Error('This list of tickets is gone.')
    }
    this.#keep({ backlogs: backlog ? { ...others, [folder]: backlog } : others })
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

  async #command(agent: Agent): Promise<string[]> {
    if (agent === 'claude') {
      return this.#claude()
    }
    const command = which(COMMANDS[agent])
    if (!command) {
      throw new Error(`${NAMES[agent]} is not installed.`)
    }
    return [command]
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
      const { isAssistant, before } = session
      return [
        ...(isAssistant ? [assistantRules(home), projectRules(this.settings.roots)] : []),
        ...(before && !copied(session) ? [goOnRules({ ...before, agent: NAMES[before.agent] })] : []),
        ownRules(path.join(this.#folder(id), 'files')),
      ].join('\n\n')
    }
    const command = () => this.#command(session.agent)
    // The settings and skills in a folder count as well, so only those that the owner trusts.
    const folders = () => {
      const roots = session.isAssistant ? this.settings.roots.filter(isFolder) : []
      // A name can lead somewhere else since the owner added it.
      return roots.map(one => fs.realpathSync(one)).filter(one => this.#trusts(one))
    }
    const options: Options = { session, home: this.#folder(id), rules, limits: this.#limits, command, folders }
    const Kind = { claude: ClaudeChat, codex: CodexChat, antigravity: AcpChat, grok: AcpChat }[session.agent]
    const chat: Chat = new Kind(options)
    const started = fs.statSync(path.join(this.#folder(id), 'program/process.json'), { throwIfNoEntry: false })
    const isResumed = chat.resume()
    await chat.load(started?.mtimeMs)
    if (isResumed) {
      this.#save(session) // it may have learned what the last Agent Hub did not hear any more
    }
    chat.offer(this.#models[session.agent] ?? [])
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
      ...{ model: null, from: null, before: null, isAssistant: false, last: now() },
      ...fields,
    }
    session.mode = modeFor(session.agent, session.mode)
    this.#sessions.set(session.id, session)
    this.change()
    return session.id
  }

  /** A new session of Agent Hub in the place of another one, or beside it. */
  #makeLike(old: Session, next: Partial<Session>) {
    const { folder, project, name, mode, isAssistant } = old
    const made = this.#make({ folder, project, name, mode, isAssistant, ...next })
    const moved = this.settings.moved[nameOf(old)]
    if (moved) {
      this.#keep({ moved: { ...this.settings.moved, [made]: moved } })
    }
    return made
  }

  /** A new session in the folder of a project. */
  newSession(folder: string) {
    return this.#make({ folder, project: mainFolderOf(folder) })
  }

  /** Open a session from the logs. It stays one of the program in which it was started. */
  openLog(log: string) {
    const all = (this.#found ?? []).flatMap(({ folder, sessions }) =>
      sessions.map(one => ({ ...one, project: folder })),
    )
    const found = all.find(one => one.id === log)
    if (!found) {
      throw new Error('This session is no longer in the list.')
    }
    const { agent, id, name, folder, last, project } = found
    const old = [...this.#sessions.values()].find(one => id === (one.claude ?? one.thread?.id))
    if (old) {
      return old.id
    }
    // The worktree of a finished task may be gone. The session can go on in the repository itself.
    const fields = { agent, from: agent, folder: isFolder(folder) ? folder : project, project, name, last }
    return agent === 'codex'
      ? this.#make({ ...fields, thread: { id, log: found.log } })
      : this.#make({ ...fields, claude: isSessionId(id) ? id : null })
  }

  /**
   * A new session of Agent Hub that knows what was said in another one. That one stays as it is. The same
   * agent answers in both, unless another one is named.
   */
  async continueHere(id: string, agent?: Agent) {
    const old = this.#sessions.get(id)
    if (!old) {
      throw new Error('There is no such session.')
    }
    const next = { agent: agent ?? old.agent, before: await this.#past(old) }
    const isIt = (one: Session) => one.agent === next.agent && one.before?.id === next.before?.id
    const unused = [...this.#sessions.values()].find(one => one.before && isIt(one) && this.#isUnused(one.id))
    const made = unused?.id ?? this.#makeLike(old, next)
    if (old.isAssistant) {
      this.#keep({ assistant: made })
    }
    return made
  }

  #isUnused(id: string) {
    return !fs.existsSync(this.#folder(id))
  }

  /** What was said in a session, for the one that goes on with it. */
  async #past({ id: own, agent, claude, thread, name, folder }: Session): Promise<Session['before']> {
    const id = claude ?? thread?.id
    if (!id) {
      return null
    }
    const about = { agent, id, name, folder }
    if (agent === 'claude' || agent === 'codex') {
      return { ...about, log: agent === 'claude' ? await findLog(id) : thread!.log }
    }
    // The others keep it in files that only they can read.
    const log = path.join(this.#folder(own), 'chat.md')
    const { items } = await this.chat(own)
    if (items.some(item => item.id === 'unread')) {
      throw new Error(
        `${NAMES[agent]} could not tell what was said here, so another agent would not know it. Run "agent-hub restart" and try again.`,
      )
    }
    writeWhole(log, inWords(items))
    return { ...about, log }
  }

  /** Let an agent answer with one of its models. Returns the session in which it does. */
  async choose(id: string, agent: Agent, model: string | null) {
    const old = this.#sessions.get(id)
    if (!old) {
      throw new Error('There is no such session.')
    }
    if (old.agent !== agent && old.from) {
      throw new Error(`A session of ${NAMES[old.from]} stays one. Continue it as an Agent Hub session first.`)
    }
    const made = old.agent === agent ? id : await this.#change(old, agent)
    ;(await this.chat(made)).setModel(model)
    return made
  }

  /** The same session with another agent. Once something was said in it, that is a new one. */
  async #change(old: Session, agent: Agent) {
    if (!this.#isUnused(old.id)) {
      if ((this.chats.get(old.id)?.state().is ?? 'idle') !== 'idle') {
        throw new Error('It is still at work. Stop it first, or wait until it is done.')
      }
      return this.continueHere(old.id, agent)
    }
    const made = this.#makeLike(old, { agent, before: old.before })
    if (old.isAssistant) {
      this.#keep({ assistant: made })
    }
    for (const all of [this.#sessions, this.#loading, this.chats, this.#helpers, this.#news]) {
      all.delete(old.id)
    }
    this.emit('replaced', old.id, made)
    return made
  }

  openAssistant(isNew: boolean) {
    const { assistant, assistantFolder } = this.settings
    if (assistant && this.#sessions.has(assistant) && !isNew) {
      return assistant
    }
    if (assistant && (this.chats.get(assistant)?.state().is ?? 'idle') !== 'idle') {
      throw new Error('The assistant is still at work. Stop it first.')
    }
    const own = path.join(root(), ASSISTANT)
    fs.mkdirSync(own, { recursive: true, mode: 0o700 })
    const folder = assistantFolder || fs.realpathSync(own)
    const id = this.#make({ folder, project: folder, name: 'Assistant', isAssistant: true })
    this.#keep({ assistant: id })
    return id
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

  async #send(id: string, text: string, { trusts, goesOn = false, pictures, files = [] }: Said): Promise<Ask | null> {
    const chat = await this.chat(id)
    const { session } = chat
    // A program without work can start anew for the message, which is as good as none.
    if (!chat.isRunning || chat.state().is === 'idle') {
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
    const others: string[] = thread?.log ? programsWithFile(thread.log, own) : claude ? await programsWith(claude) : []
    if (!goesOn && others.some(one => !this.#known.get(id)?.includes(one))) {
      return { ask: 'elsewhere' }
    }
    this.#known.set(id, others)
    session.last = now()
    fs.mkdirSync(this.#folder(id), { recursive: true, mode: 0o700 })
    this.#save(session)
    const attached = files.length > 0 ? new Attached(this.#folder(id)) : null
    try {
      const saved = files.map(file => attached!.save(file))
      await chat.send(withFiles(text, saved), pictures)
    } catch (error) {
      attached?.remove() // they go back to the owner with the message
      throw error
    } finally {
      attached?.close()
    }
    return null
  }

  /** Whether the owner trusts a folder: they said so here, or in Claude Code's own question. */
  #trusts(folder: string) {
    const own = path.join(root(), ASSISTANT)
    if (fs.lstatSync(own, { throwIfNoEntry: false })?.isDirectory() && folder === fs.realpathSync(own)) {
      return true // Agent Hub made it. A link there can lead to any folder.
    }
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
