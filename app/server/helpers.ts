// The sub-agents that a session started by itself. Claude Code keeps a log and a description of each
// in the folder of the session.
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'

import { readEnd, readLog, take } from '../../extension/lib/history.js'
import { findLog, programsWith } from '../../extension/lib/hub.js'
import { Items } from '../../extension/lib/items.js'
import type { Helper, Item, WorkerState } from '../shared/types.ts'
import type { Chat } from './chat.ts'
import { keepPicture } from './pictures.ts'
import { inWords } from './workers.ts'

const SHOWN = 50
const QUIET = 10 * 60 * 1000 // after this long without a step, one of another program counts as stopped
const ENDING = '.meta.json'

// biome-ignore lint/suspicious/noExplicitAny: what Claude Code writes has no types of its own
type Any = any

type Found = { helper: Helper; start: number; last: number }

/** What is known of the sub-agents of one session. */
export class Helpers {
  /** The latest ones, newest first. */
  list: Helper[] = []
  #chat: Chat
  #folder: string | null = null
  #done = new Map<string, Found>()

  constructor(chat: Chat) {
    this.#chat = chat
  }

  logOf(id: string) {
    return path.join(this.#folder ?? '', `agent-${id}.jsonl`)
  }

  async look() {
    const { claude } = this.#chat.session
    const log = this.#folder ? null : await findLog(claude)
    this.#folder ??= log && path.join(log.replace(/\.jsonl$/, ''), 'subagents')
    if (!this.#folder) {
      return // nothing was sent yet
    }
    const names = (await fs.readdir(this.#folder).catch(() => [])).filter(name => name.endsWith(ENDING))
    const found = await Promise.all(names.map(name => this.#read(name.slice('agent-'.length, -ENDING.length))))
    const all = new Map(found.filter(one => one !== null).map(one => [one.helper.id, one]))
    // To stop a sub-agent also stops those that it started.
    const isStopped = ({ parent }: Helper): boolean => {
      const above = parent && all.get(parent)?.helper
      return Boolean(above && (above.state === 'stopped' || isStopped(above)))
    }
    this.list = [...all.values()]
      .sort((a, b) => b.start - a.start)
      .slice(0, SHOWN)
      .map(({ helper }) =>
        helper.state === 'working' && isStopped(helper) ? { ...helper, state: 'stopped', about: 'stopped' } : helper,
      )
  }

  /** A sub-agent with its start, or null while its files are being written. */
  async #read(id: string): Promise<Found | null> {
    const log = this.logOf(id)
    const file = await fs.stat(log).catch(() => null)
    const known = this.#done.get(id)
    if (known && known.last === file?.mtimeMs) {
      return known // it can go on again, but not without a word in its log
    }
    const about = await fs
      .readFile(log.replace(/\.jsonl$/, ENDING), 'utf8')
      .then(text => JSON.parse(text) as Any)
      .catch(() => null)
    if (!about || !file) {
      return null
    }
    const { description, agentType, toolUseId: call, parentAgentId: parent = null, finished: isDone } = about
    const state = isDone ? 'done' : (await this.#isAtWork(id, file.mtimeMs)) ? 'working' : 'stopped'
    const end = state === 'working' ? Date.now() : file.mtimeMs
    const time = inWords(Math.floor((end - file.birthtimeMs) / 60_000))
    const words = { working: `at work, ${time}`, done: `done, ${time}`, stopped: 'stopped' }[state]
    const helper: Helper = { id, call, parent, name: description || agentType, state, about: words }
    const one = { helper, start: file.birthtimeMs, last: file.mtimeMs }
    if (isDone) {
      this.#done.set(id, one)
    }
    return one
  }

  /** Whether one that is not done is still at work, when it wrote its last step at this time. */
  async #isAtWork(id: string, last: number) {
    const { session, home, isRunning } = this.#chat
    if (isRunning) {
      if (this.#chat.state().is === 'idle' || this.#chat.isOver(id)) {
        return false
      }
      const program = await fs.stat(path.join(home, 'program/process.json')).catch(() => null)
      return last > (program?.mtimeMs ?? 0) // or it ended with an earlier program
    }
    return Date.now() - last < QUIET && (await programsWith(session.claude)).length > 0
  }
}

/** Show what a sub-agent did. Its log says of each entry that it is not one of the session itself. */
const show = (items: Any, entry: Any) => take(items, { ...entry, isSidechain: false })

/** One sub-agent and what it does. Events: `item` with each new or changed item, and `state`. */
export class SubAgent extends EventEmitter<{ item: [Item]; state: [] }> {
  #helpers: Helpers
  #helper: Helper
  #items: Any
  #end: number | null = null // up to where its log was read
  #isReading = false

  private constructor(helpers: Helpers, helper: Helper, folder: string) {
    super()
    this.#helpers = helpers
    this.#helper = helper
    this.#items = new (Items as Any)((item: Item) => this.emit('item', item), folder, keepPicture)
  }

  /** The sub-agent, or null when the session has no such one. */
  static async find(helpers: Helpers, id: string, folder = '') {
    const helper = helpers.list.find(one => one.id === id)
    if (!helper) {
      return null
    }
    const found = new SubAgent(helpers, helper, folder)
    await found.follow()
    return found
  }

  get items(): Item[] {
    return this.#items.list
  }

  state(): WorkerState {
    const { name, state, about } = this.#helper
    return { kind: 'helper', is: state === 'working' ? 'working' : 'idle', name, agent: 'claude', about }
  }

  /** Take over what it did since the last time. */
  async follow() {
    if (this.#isReading) {
      return
    }
    this.#isReading = true
    try {
      const before = this.#helper
      this.#helper = this.#helpers.list.find(({ id }) => id === before.id) ?? before
      const log = this.#helpers.logOf(before.id)
      const { entries, end } = this.#end === null ? await readEnd(log, show) : await readLog(log, this.#end)
      this.#end = end
      entries.forEach(entry => show(this.#items, entry))
      if (this.#helper.state !== 'working') {
        this.#items.stop()
      }
      if (this.#helper.about !== before.about) {
        this.emit('state')
      }
    } finally {
      this.#isReading = false
    }
  }
}
