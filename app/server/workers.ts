// The tasks that the task runner split, and what one of their workers does. It reads what the runner
// keeps of each task.
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'

import { Items, whyFailed } from '../../extension/lib/items.js'
import { partFolder, readRun, readRuns, runsFolder, stopWorker } from '../../extension/lib/runs.js'
import type { Item, Part, Run, WorkerState } from '../shared/types.ts'
import { keepPicture } from './pictures.ts'

const LAST_WORDS = 2000
const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' }

// biome-ignore lint/suspicious/noExplicitAny: the records of the runner have no types of their own
type Any = any

export const inWords = (minutes: number) => (minutes < 1 ? 'under 1 min' : `${minutes} min`)

/** How a worker is doing. */
const describePart = ({ state, minutes, limit }: Any) => {
  const how: Record<string, string> = {
    waiting: 'waits for its turn',
    working: `at work, ${minutes} of ${limit} min`,
    not_started: 'not started',
    stopped: 'stopped',
  }
  return how[state] ?? `${state}, ${inWords(minutes)}`
}

const partOf = (part: Any): Part => {
  const { name, agent, state, reason } = part
  return { name, agent, state, about: describePart(part), reason }
}

/** What a split task is about: its ticket, and the words that follow it in the name of its branch. */
const titleOf = ({ ticket, branch }: Any) => {
  const after = branch.slice(branch.toLowerCase().indexOf(ticket.toLowerCase()) + ticket.length)
  const words = after.replace(/[-_/]+/g, ' ').trim()
  return words ? `${ticket}: ${words}` : ticket
}

/** A part of a split task, or null when there is no such one. */
const findPart = async (run: string, name: string): Promise<Any> => {
  const found: Any = /^[\w.-]+$/.test(run) && !run.startsWith('.') ? await readRun(run) : null
  return found?.parts.find((part: Any) => part.name === name) ?? null
}

const foldersOf = (run: string, part: string) =>
  [part, 'joined'].map(name => path.join(runsFolder(), run, 'trees', name))

/** The worktree of a worker, and the one that holds its files once the parts are joined. Null without such a worker. */
export const workerFolders = async (run: string, part: string) =>
  (await findPart(run, part)) ? foldersOf(run, part) : null

/** The latest split tasks, newest first. Each names the Claude Code session that started it. */
export const listRuns = async (): Promise<Run[]> =>
  (await readRuns()).map((run: Any) => {
    const { name, session, state, reason, isRunning, parts } = run
    return { name, title: titleOf(run), session, state, reason, isRunning, parts: parts.map(partOf) }
  })

/** Events: `item` with each new or changed item, and `state` when the worker got further. */
export class Worker extends EventEmitter<{ item: [Item]; state: [] }> {
  readonly run: string
  #part: Any
  #items: Any
  #offset = 0 // how much of the log is in the items
  #isOver = false
  #shown = ''

  private constructor(run: string, part: Any) {
    super()
    this.run = run
    this.#part = part
    this.#items = new (Items as Any)((item: Item) => this.emit('item', item), foldersOf(run, part.name)[0], keepPicture)
  }

  /** The worker, or null when there is no such task or part. */
  static async find(run: string, name: string) {
    const part = await findPart(run, name)
    if (!part) {
      return null
    }
    const worker = new Worker(run, part)
    await worker.follow()
    return worker
  }

  get items(): Item[] {
    return this.#items.list
  }

  state(): WorkerState {
    const { name, agent, state } = this.#part
    const is = state === 'working' ? 'working' : 'idle'
    return { kind: 'worker', is, name, agent, about: describePart(this.#part) }
  }

  async stop() {
    if (this.#part.state !== 'working') {
      throw new Error('This worker is not at work any more.')
    }
    await stopWorker(this.run, this.#part.name)
  }

  /** Take over what the worker did since the last time. */
  async follow() {
    // First the state: when it says that the worker is done, the log is complete.
    const run: Any = await readRun(this.run)
    this.#part = run?.parts.find((part: Any) => part.name === this.#part.name) ?? this.#part
    const { state, name } = this.#part
    if (!this.#isOver && state !== 'waiting') {
      const folder = partFolder(this.run, name)
      if (this.items.length === 0) {
        const brief = await fs.readFile(path.join(folder, 'brief.txt'), 'utf8').catch(() => '')
        brief && this.#items.add('you', { text: brief.trim() })
      }
      await this.#readLog(path.join(folder, 'stdout.log'))
      if (state !== 'working') {
        this.#isOver = true
        await this.#finish(folder)
      }
    }
    const shown = JSON.stringify(this.state())
    if (shown !== this.#shown) {
      this.#shown = shown
      this.emit('state')
    }
  }

  async #finish(folder: string) {
    const { agent, state, reason } = this.#part
    this.#items.stop()
    const hasWords = reason.includes('stderr.log')
    const words = hasWords ? await fs.readFile(path.join(folder, 'stderr.log'), 'utf8').catch(() => '') : ''
    const said = [`${NAMES[agent]}, ${describePart(this.#part)}. ${reason}`.trim(), words.trim().slice(-LAST_WORDS)]
    this.#items.add('note', { isError: state !== 'passed', text: said.filter(Boolean).join('\n') })
  }

  /** Read the lines that are new and complete. */
  async #readLog(log: string) {
    const file = await fs.open(log).catch(() => null)
    if (!file) {
      return // it writes nothing yet
    }
    try {
      const size = Math.max(0, (await file.stat()).size - this.#offset)
      const { buffer, bytesRead } = await file.read(Buffer.alloc(size), 0, size, this.#offset)
      const end = buffer.lastIndexOf('\n', bytesRead) + 1
      this.#offset += end
      for (const line of buffer.toString('utf8', 0, end).split('\n')) {
        this.#readLine(line)
      }
    } finally {
      await file.close()
    }
  }

  #readLine(line: string) {
    let event: Any
    try {
      event = JSON.parse(line)
    } catch {
      return // not a message
    }
    if (this.#part.agent === 'codex') {
      this.#items.codex(event)
    } else if (event.type === 'assistant') {
      this.#items.assistant(event.message)
    } else if (event.type === 'user') {
      this.#items.results(event.message)
    } else if (event.type === 'result') {
      const why = whyFailed(event)
      if (why) {
        this.#items.add('note', { isError: true, text: why })
      } else if (!this.items.some(item => item.kind === 'text' && item.text === event.result)) {
        this.#items.add('text', { text: event.result }) // the log of an older runner holds nothing else
      }
    }
  }
}
