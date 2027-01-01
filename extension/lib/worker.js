'use strict'
// A worker of a split task and the tab to watch it in. It can be stopped, but takes no messages.
const fs = require('node:fs/promises')
const path = require('node:path')

const vscode = require('vscode')

const runs = require('./runs')
const { Items, whyFailed } = require('./items')
const { Tab } = require('./tab')

const AGENTS = { claude: 'Claude', codex: 'Codex' }
const LAST_WORDS = 2000

const time = minutes => (minutes < 1 ? 'under 1 min' : `${minutes} min`)

/** One line that says how a worker is doing. */
const describeWorker = ({ agent, state, minutes, limit }) => {
  const how = {
    waiting: 'waits for its turn', working: `at work, ${minutes} of ${limit} min`, not_started: 'not started', stopped: 'stopped',
  }
  return `${AGENTS[agent]}, ${how[state] ?? `${state}, ${time(minutes)}`}`
}

class Worker extends Tab {
  #offset = 0 // how much of the log is in the items
  #isOver = false
  #shown = ''
  #isStopping = false
  #items

  constructor(extensionUri, run, part, closed) {
    super(extensionUri)
    Object.assign(this, { run: run.name, ticket: run.ticket, part, closed })
    this.#items = new Items(item => this.put(item), this.folders[0])
  }

  get title() {
    return `${this.part.name} (${this.ticket})`
  }

  /** Its own worktree, and the one that holds its files once the parts are joined. */
  get folders() {
    return [this.part.name, 'joined'].map(name => path.join(runs.runsFolder(), this.run, 'trees', name))
  }

  list() {
    return this.#items.list
  }

  state() {
    return { isWorker: true, is: this.part.state === 'working' ? 'working' : 'idle', about: describeWorker(this.part) }
  }

  saved() {
    return { worker: { run: this.run, part: this.part.name } }
  }

  /** Take over what the worker did since the last time. */
  async follow() {
    // First the state: when it says that the worker is done, the log is complete.
    const run = await runs.readRun(this.run)
    this.part = run?.parts.find(({ name }) => name === this.part.name) ?? this.part
    const { state, reason } = this.part
    const folder = runs.partFolder(this.run, this.part.name)
    if (!this.#isOver && state !== 'waiting') {
      if (this.#items.list.length === 0) {
        const brief = await fs.readFile(path.join(folder, 'brief.txt'), 'utf8').catch(() => '')
        brief && this.#items.add('you', { text: brief.trim() })
      }
      await this.#readLog(path.join(folder, 'stdout.log'))
      if (state !== 'working') {
        this.#isOver = true
        this.#items.stop()
        const words = reason.includes('stderr.log') ? await fs.readFile(path.join(folder, 'stderr.log'), 'utf8').catch(() => '') : ''
        const text = [`${describeWorker(this.part)}. ${reason}`.trim(), words.trim().slice(-LAST_WORDS)].filter(Boolean).join('\n')
        this.#items.add('note', { isError: state !== 'passed', text })
        if (this.#isStopping && state === 'passed') {
          this.#items.add('note', { isError: true, text: 'It was done before it could be stopped.' })
        }
      }
    }
    const shown = JSON.stringify(this.state())
    if (shown !== this.#shown) {
      this.#shown = shown
      this.update()
    }
  }

  /** Read the lines that are new and complete. */
  async #readLog(log) {
    const file = await fs.open(log).catch(() => null)
    if (!file) {
      return // it writes nothing yet
    }
    try {
      const { size } = await file.stat()
      const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.max(0, size - this.#offset)), 0, size - this.#offset, this.#offset)
      const end = buffer.lastIndexOf('\n', bytesRead) + 1
      this.#offset += end
      for (const line of buffer.toString('utf8', 0, end).split('\n')) {
        this.#readLine(line)
      }
    } finally {
      await file.close()
    }
  }

  #readLine(line) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return // not a message
    }
    if (this.part.agent === 'codex') {
      this.#items.codex(event)
    } else if (event.type === 'assistant') {
      this.#items.assistant(event.message)
    } else if (event.type === 'user') {
      this.#items.results(event.message)
    } else if (event.type === 'result') {
      const why = whyFailed(event)
      if (why) {
        this.#items.add('note', { isError: true, text: why })
      } else if (!this.#items.list.some(({ kind, text }) => kind === 'text' && text === event.result)) {
        this.#items.add('text', { text: event.result }) // the log of an older runner holds nothing else
      }
    }
  }

  received(message) {
    if (message.type === 'stop') {
      this.#isStopping = true
      runs.stopWorker(this.run, this.part.name).catch(error => {
        this.#isStopping = false
        vscode.window.showErrorMessage(`Agent Hub: ${error.message}`)
      })
      return
    }
    const own = `${this.folders[0]}/`
    const file = message.href?.replace(/^file:\/\//, '')
    super.received(file?.startsWith(own) ? { ...message, href: file.slice(own.length) } : message) // it may have moved
  }
}

module.exports = { AGENTS, Worker, describeWorker }
