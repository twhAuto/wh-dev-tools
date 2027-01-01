// The tasks that the task runner split, and what one of their workers does. It reads what the runner
// keeps of each task.
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'

import { Items, whyFailed } from '../../extension/lib/items.js'
import { partFolder, readRun, readRuns, runsFolder, stopWorker } from '../../extension/lib/runs.js'
import type { Item, Part, Run, WorkerState } from '../shared/types.ts'

const LAST_WORDS = 2000
const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' }

// biome-ignore lint/suspicious/noExplicitAny: the records of the runner have no types of their own
type Any = any

/** One line that says how a worker is doing. */
const describePart = ({ agent, state, minutes, limit }: Any) => {
  const time = minutes < 1 ? 'under 1 min' : `${minutes} min`
  const how: Record<string, string> = {
    waiting: 'waits for its turn',
    working: `at work, ${minutes} of ${limit} min`,
    not_started: 'not started',
    stopped: 'stopped',
  }
  return `${NAMES[agent]}, ${how[state] ?? `${state}, ${time}`}`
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

/** The latest split tasks, newest first. */
export const listRuns = async (): Promise<Run[]> =>
  (await readRuns()).map((run: Any) => {
    const { name, state, reason, isRunning, parts } = run
    return { name, title: titleOf(run), state, reason, isRunning, parts: parts.map(partOf) }
  })

/** Events: `item` with each new or changed item, and `state` when the worker got further. */
export class Worker extends EventEmitter<{ item: [Item]; state: [] }> {
  readonly run: string
  #part: Any
  #items: Any
  #offset = 0 // how much of the log is in the items
  #isOver = false
  #isStopping = false
  #shown = ''

  private constructor(run: string, part: Any) {
    super()
    this.run = run
    this.#part = part
    this.#items = new (Items as Any)((item: Item) => this.emit('item', item), this.folders[0])
  }

  /** The worker, or null when there is no such task or part. */
  static async find(run: string, name: string) {
    const found: Any = /^[\w.-]+$/.test(run) && !run.startsWith('.') ? await readRun(run) : null
    const part = found?.parts.find((one: Any) => one.name === name)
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

  /** Its own worktree, and the one that holds its files once the parts are joined. */
  get folders() {
    return [this.#part.name, 'joined'].map(name => path.join(runsFolder(), this.run, 'trees', name))
  }

  state(): WorkerState {
    const { name, state } = this.#part
    return { kind: 'worker', is: state === 'working' ? 'working' : 'idle', name, about: describePart(this.#part) }
  }

  async stop() {
    this.#isStopping = true
    try {
      await stopWorker(this.run, this.#part.name)
    } catch (error) {
      this.#isStopping = false
      throw error
    }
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
    const { state, reason } = this.#part
    this.#items.stop()
    const hasWords = reason.includes('stderr.log')
    const words = hasWords ? await fs.readFile(path.join(folder, 'stderr.log'), 'utf8').catch(() => '') : ''
    const said = [`${describePart(this.#part)}. ${reason}`.trim(), words.trim().slice(-LAST_WORDS)]
    this.#items.add('note', { isError: state !== 'passed', text: said.filter(Boolean).join('\n') })
    if (this.#isStopping && state === 'passed') {
      this.#items.add('note', { isError: true, text: 'It was done before it could be stopped.' })
    }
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
