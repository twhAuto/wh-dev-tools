'use strict'
// One chat with Claude Code. It runs as a program that reads and writes one JSON message per line, as
// its Agent SDK does. The program starts with the first message and is stopped when nothing happens.
const { spawn } = require('node:child_process')
const { EventEmitter } = require('node:events')
const readline = require('node:readline')

const { Items, describe, nameOf } = require('./items')

const SLICE = 'agenthub.slice' // all chats together share its limits
const REST = 20 * 60 * 1000 // without work for this long, the program ends; the next message resumes it
const PATIENCE = 30 * 1000 // after a command in the background, how long Claude has to say what came of it
const ours = new Set() // the processes of all chats here
const LAST_WORDS = 2000

/** The command that runs Claude Code within limits, so that the computer stays responsive. */
const limited = (command, { memory, cores }) => [
  'systemd-run', '--user', '--scope', '--quiet', `--slice=${SLICE}`, `--property=MemoryMax=${memory}G`,
  '--property=MemorySwapMax=0', `--property=CPUQuota=${cores * 100}%`, '--', ...command,
]

/** The environment without what belongs to VS Code or to a Claude session around it. */
const environment = (all = process.env) =>
  Object.fromEntries(
    Object.entries(all).filter(([name]) => !/^(CLAUDECODE$|CLAUDE_CODE_|ELECTRON_|VSCODE_)/.test(name)),
  )

const STREAM = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']

const modelsOf = reply =>
  reply.models.map(({ value, displayName, description }) => ({ value, name: displayName ?? value, about: description ?? '' }))

/**
 * The models that the owner can use. Claude Code names them before any message, so this costs nothing.
 * It uses only the login and settings of the owner, and runs no hooks and no MCP servers.
 */
const readModels = ({ claude, folder, limits, start = spawn, patience = PATIENCE }) =>
  new Promise((resolve, reject) => {
    const [program, ...options] = limited([
      claude, ...STREAM, '--no-session-persistence', '--strict-mcp-config', '--setting-sources', 'user',
      '--settings', '{"disableAllHooks":true}',
    ], limits)
    const started = start(program, options, { cwd: folder, env: environment() })
    const timer = setTimeout(() => started.kill(), patience)
    readline.createInterface({ input: started.stdout }).on('line', line => {
      if (line.includes('"control_response"')) {
        const { response } = JSON.parse(line)
        if (response.response?.models) {
          resolve(modelsOf(response.response))
        }
        started.stdin.end()
      }
    })
    started.stdin.on('error', () => {})
    started.on('error', reject)
    started.on('close', () => {
      clearTimeout(timer)
      reject(new Error('Claude Code did not name its models.')) // without effect when it did
    })
    started.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } })}\n`)
  })

/**
 * Events: `item` with each new or changed item, and `state` when anything that `state()` returns changed.
 */
class Chat extends EventEmitter {
  #process = null
  #requests = 0
  #isWorking = false
  #isStopping = false
  #words = '' // the end of what the program wrote to its error output
  #background = new Map() // commands that go on after the answer, and whether each is done
  #news = null
  #rest = null
  #current = null // the mode that the running program reports; an approval can change it until it ends
  #choices = new Map() // what to do when the program accepts a new mode or model

  constructor({ folder, session = null, name = null, rules = null, items = [], mode = 'manual', model = null, limits, claude = 'claude', start = spawn, rest = REST, patience = PATIENCE }) {
    super()
    Object.assign(this, { folder, session, name, rules, mode, model, limits, claude, start, rest, patience })
    this.models = []
    this.items = new Items(item => this.emit('item', item))
    this.items.list.push(...items)
  }

  state() {
    const isWaiting = this.items.list.some(item => item.isOpen)
    return {
      name: this.name, folder: this.folder, mode: this.#current ?? this.mode, model: this.model, models: this.models,
      is: isWaiting ? 'waiting' : this.#isWorking ? 'working' : this.#background.size > 0 ? 'background' : 'idle',
    }
  }

  /** Show which models there are. What the chat's own program says comes first. */
  offer(models) {
    if (this.models.length === 0) {
      this.models = models
      this.emit('state')
    }
  }

  get isRunning() {
    return this.#process !== null
  }

  send(text) {
    this.name ??= text.trim().split('\n')[0].slice(0, 60)
    this.items.add('you', { text })
    this.#write({ type: 'user', message: { role: 'user', content: text } })
    this.#work(true)
  }

  /**
   * Answer a question about a tool.
   * @param {{ allow: boolean, always?: boolean, message?: string, answers?: Record<string, string> }} answer
   */
  answer(id, { allow, always = false, message = '', answers }) {
    const item = this.items.get(id)
    if (!item?.isOpen) {
      return // answered already, or the program no longer waits for it
    }
    const response = allow
      ? {
          behavior: 'allow',
          updatedInput: answers ? { ...item.input, answers } : item.input,
          ...(always && { updatedPermissions: item.always }),
        }
      : { behavior: 'deny', message: message || 'The user does not want this. Ask what they want instead.' }
    this.#write({ type: 'control_response', response: { subtype: 'success', request_id: item.request, response } })
    this.items.put({ ...item, isOpen: false, answer: { allow, always, message, answers } })
    this.emit('state')
  }

  stop() {
    if (this.#process && this.#isWorking) {
      this.#isStopping = true
      this.#ask({ subtype: 'interrupt' })
    } else if (this.#background.size > 0) {
      this.items.add('note', { text: 'Stopped.' })
      this.close()
    }
  }

  /** The mode that the owner chose. It holds until they choose another, also in the next program. */
  setMode(mode) {
    this.#choose({ subtype: 'set_permission_mode', mode: mode === 'manual' ? 'default' : mode }, () => {
      this.mode = mode
      this.#current = null
    })
  }

  setModel(model) {
    this.#choose({ subtype: 'set_model', model: model ?? undefined }, () => (this.model = model))
  }

  /** A running program can refuse a choice. Until it agrees, the chat shows what really applies. */
  #choose(request, accepted) {
    const apply = () => {
      accepted()
      this.emit('state')
    }
    if (this.#process) {
      this.#ask(request, apply)
    } else {
      apply()
    }
  }

  /** End the program. The chat itself can go on later. */
  close() {
    const ending = this.#process
    clearTimeout(this.#rest)
    if (ending) {
      const isBusy = this.#isWorking || this.#background.size > 0
      this.#ended('closed') // a message that comes now starts a new program
      if (isBusy) {
        ending.kill() // nobody would see what it still does
        return
      }
      ending.stdin.end()
      setTimeout(() => ending.kill(), 5000).unref()
    }
  }

  #open() {
    const command = [
      this.claude, ...STREAM, '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--permission-mode', this.mode,
      ...(this.model && this.model !== 'default' ? ['--model', this.model] : []),
      ...(this.session ? ['--resume', this.session] : []),
      ...(this.rules ? ['--append-system-prompt', this.rules] : []),
    ]
    const [program, ...options] = this.limits ? limited(command, this.limits) : command
    const started = this.start(program, options, { cwd: this.folder, env: environment() })
    this.#process = started
    this.#words = ''
    ours.add(started.pid)
    started.on('close', () => ours.delete(started.pid))
    started.stdin.on('error', () => {}) // it ended; the exit below says why
    started.stderr.on('data', data => (this.#words = (this.#words + data).slice(-LAST_WORDS)))
    const lines = readline.createInterface({ input: started.stdout })
    lines.on('line', line => this.#read(line))
    const ended = why => {
      if (this.#process === started) {
        this.#ended(why)
      }
    }
    started.on('error', error => ended(error.message))
    started.on('close', (code, signal) => ended(signal ?? code))
    this.#ask({ subtype: 'initialize' })
  }

  #write(message) {
    if (!this.#process) {
      this.#open()
    }
    this.#process.stdin.write(`${JSON.stringify(message)}\n`)
  }

  #ask(request, accepted = () => {}) {
    const id = `hub-${++this.#requests}`
    this.#write({ type: 'control_request', request_id: id, request })
    this.#choices.set(id, accepted)
  }

  #work(isWorking) {
    this.#isWorking = isWorking
    clearTimeout(this.#rest)
    clearTimeout(this.#news)
    if (!isWorking) {
      this.#rest = setTimeout(() => this.#background.size === 0 && this.close(), this.rest).unref()
      if ([...this.#background.values()].includes(true)) {
        this.#news = setTimeout(() => this.#told(), this.patience).unref()
      }
    }
    this.emit('state')
  }

  /** Claude says what came of the commands that are done, or it had long enough to do so. */
  #told() {
    this.#background.forEach((isDone, task) => isDone && this.#background.delete(task))
    if (!this.#isWorking) {
      this.#work(false)
    }
  }

  #ended(why) {
    const wasWorking = this.#isWorking
    this.#process = null
    this.#current = null
    this.#choices.clear()
    this.#background.clear()
    for (const item of this.items.list.filter(one => one.isOpen || one.state === 'running')) {
      this.items.put({ ...item, isOpen: false, ...(item.state && { state: 'stopped' }) })
    }
    if (wasWorking) {
      const words = this.#words.trim()
      this.items.add('note', { isError: true, text: `Claude Code ended before it was done (${why}).${words ? `\n${words}` : ''}` })
    }
    this.#work(false)
  }

  #read(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return // not for us, such as a warning of another program
    }
    const reader = {
      system: this.#system, stream_event: this.#stream, assistant: this.#assistant, user: this.#user, result: this.#result,
      control_request: this.#question, control_response: this.#reply, control_cancel_request: this.#withdrawn,
    }[message.type]
    reader?.call(this, message)
  }

  #system(message) {
    if (message.permissionMode) {
      this.#current = message.permissionMode === 'default' ? 'manual' : message.permissionMode
      this.session = message.session_id
      this.emit('state')
    }
    if (message.subtype === 'task_started') {
      this.#background.set(message.task_id, false)
    }
    if (message.subtype === 'task_notification' && this.#background.has(message.task_id)) {
      this.#background.set(message.task_id, true) // the news of it comes in an answer of its own
      if (!this.#isWorking) {
        this.#work(false)
      }
    }
  }

  #stream({ event, parent_tool_use_id: helper }) {
    if (helper) {
      return // what a helper writes is for the agent that started it
    }
    if (event.type === 'message_start') {
      this.message = event.message.id
      if (!this.#isWorking) {
        this.#work(true) // it goes on by itself, for example when a command in the background is done
        this.#told()
      }
    }
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      const id = `${this.message}-${event.index}`
      const before = this.items.get(id)?.text ?? ''
      this.items.put({ id, kind: 'text', isLive: true, message: this.message, text: before + event.delta.text })
    }
  }

  #assistant({ message, parent_tool_use_id: helper }) {
    if (!helper) {
      this.items.assistant(message)
    }
  }

  #user({ message, parent_tool_use_id: helper }) {
    if (!helper) {
      this.items.results(message)
    }
  }

  #result(message) {
    if (this.#isStopping) {
      this.items.add('note', { text: 'Stopped.' })
    } else if (message.is_error || message.subtype !== 'success') {
      const why = message.result || (message.errors ?? []).join('\n') || message.subtype
      this.items.add('note', { isError: true, text: why })
    }
    this.#isStopping = false
    this.#work(false)
  }

  #question({ request_id: request, request: asked }) {
    if (asked.subtype !== 'can_use_tool') {
      const error = `Agent Hub does not know ${asked.subtype}`
      this.#write({ type: 'control_response', response: { subtype: 'error', request_id: request, error } })
      return
    }
    const { tool_name: tool, input, description, decision_reason: reason } = asked
    const kind = { AskUserQuestion: 'question', ExitPlanMode: 'plan' }[tool] ?? 'ask'
    // "For this chat" must not write to the settings of the project.
    const always = (asked.permission_suggestions ?? []).map(rule => ({ ...rule, destination: 'session' }))
    this.items.put({
      id: `ask-${request}`, kind, request, tool: nameOf(tool), about: description ?? describe(tool, input),
      reason, input, always, isOpen: true,
    })
    this.emit('state')
  }

  /** The program no longer needs the answer, for example because it was stopped. */
  #withdrawn({ request_id: request }) {
    const item = this.items.get(`ask-${request}`)
    if (item?.isOpen) {
      this.items.put({ ...item, isOpen: false })
      this.emit('state')
    }
  }

  #reply({ response }) {
    const accepted = this.#choices.get(response.request_id)
    this.#choices.delete(response.request_id)
    if (response.subtype === 'error') {
      this.items.add('note', { isError: true, text: response.error })
      this.emit('state') // the page goes back to what still applies
      return
    }
    accepted?.()
    if (response.response?.models) {
      this.models = modelsOf(response.response)
      this.emit('state')
    }
  }
}

module.exports = { Chat, SLICE, environment, limited, ours, readModels }
