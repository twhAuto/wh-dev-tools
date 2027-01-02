// One chat with Claude Code. The program reads and writes one JSON message per line, as its Agent SDK
// does. It starts with the first message, and ends when nothing happened for a while.
//
// Everything the chat shows follows from the lines of the program and from what was sent to it. After a
// restart of Agent Hub, both are read again, so `#line` and `#sent` must not do anything else.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'

import { environment } from '../../extension/lib/chat.js'
import { readLog, take } from '../../extension/lib/history.js'
import { findLog } from '../../extension/lib/hub.js'
import { Items, describe, nameOf, sentIn, whyFailed } from '../../extension/lib/items.js'
import type { Agent, Answer, ChatState, Item, Mode, Model, Rule } from '../shared/types.ts'
import { type Limits, type Message, Program } from './program.ts'

const REST = 20 * 60 * 1000 // without work for this long, the program ends; the next message resumes it
const PATIENCE = 30 * 1000 // after a command in the background, how long Claude has to say what came of it
const TITLE = 60

/** What is kept of a session, in `session.json` in its folder. */
export type Session = {
  id: string
  /** The name that Claude Code gave the session, once it has one. */
  claude: string | null
  name: string | null
  folder: string
  /** The project that it is listed under. */
  project: string
  mode: Mode
  model: string | null
  /** Where it was started, or null for Agent Hub. */
  from: Agent | null
  /** An earlier Codex session that this one goes on with. */
  codex: { name: string | null; folder: string; log: string } | null
  isAssistant: boolean
  last: number
}

type Options = {
  session: Session
  /** The folder of the session. */
  home: string
  /** What Claude Code is told beside its own rules. */
  rules: () => string
  /** The command that starts Claude Code. */
  claude: () => Promise<string[]>
  limits: Limits | null
  rest?: number
  patience?: number
}

// biome-ignore lint/suspicious/noExplicitAny: the messages of Claude Code have no types of their own
type Any = any

const modelsOf = (reply: Any): Model[] =>
  reply.models.map(({ value, displayName, description }: Any) => ({
    value,
    name: displayName ?? value,
    about: description ?? '',
  }))

/** What the owner answered, from the message that told it to Claude Code. */
const answerOf = ({ behavior, updatedInput, updatedPermissions, message }: Any): Answer => ({
  allow: behavior === 'allow',
  always: Boolean(updatedPermissions),
  message: message ?? '',
  ...(updatedInput?.answers && { answers: updatedInput.answers }),
})

/** Where the session was started. One that goes on with a Codex session is a new one from its first message on. */
export const fromOf = ({ from, codex }: Session, isUntouched: boolean) => (codex && isUntouched ? 'codex' : from)

/** Events: `item` with each new or changed item, and `state` when anything that `state()` returns changed. */
export class Chat extends EventEmitter<{ item: [Item]; state: [] }> {
  readonly session: Session
  readonly home: string
  models: Model[] = []
  #options: Options
  #items: Any = new (Items as Any)((item: Item) => this.emit('item', item))
  #program: Program | null = null
  #starting: Promise<void> = Promise.resolve()
  #closing: Promise<void> | null = null
  #requests = 0
  #isWorking = false
  #isStopping = false
  #over = new Set<string>() // commands and sub-agents that Claude Code says are done or stopped
  #background = new Map<string, boolean>() // commands that go on after the answer, and whether each is done
  #news: NodeJS.Timeout | undefined
  #rest: NodeJS.Timeout | undefined
  #current: Mode | null = null // the mode that the program reports; an approval can change it until it ends
  #choices = new Map<string, Any>() // new modes and models that the program did not accept yet
  #others = new Set<string>() // what it asked that Agent Hub does not know
  #message = '' // the one that streams in
  #isUntouched: boolean
  #log: { file: string; end: number } | null = null // of Claude Code, and up to where its entries are shown
  #lastWork = 0 // when our own program was last at work
  #following: Promise<void> | null = null

  constructor(options: Options) {
    super()
    this.#options = options
    this.session = options.session
    this.home = options.home
    this.#isUntouched = !fs.existsSync(options.home) // the folder comes with the first message
  }

  get items(): Item[] {
    return this.#items.list
  }

  isOver(task: string) {
    return this.#over.has(task)
  }

  get isRunning() {
    return this.#program !== null
  }

  state(): ChatState {
    const { name, folder, mode, model } = this.session
    const isWaiting = this.items.some(item => 'isOpen' in item && item.isOpen)
    const isBusy = this.#isWorking ? 'working' : this.#background.size > 0 ? 'background' : 'idle'
    const is = isWaiting ? 'waiting' : isBusy
    return {
      ...{ kind: 'chat', is, name, folder, mode: this.#current ?? mode, model, models: this.models },
      ...{ from: fromOf(this.session, this.#isUntouched), isUntouched: this.#isUntouched },
    }
  }

  /** Show which models there are. What the chat's own program says comes first. */
  offer(models: Model[]) {
    if (this.models.length === 0) {
      this.models = models
      this.emit('state')
    }
  }

  /** Put the earlier messages from the log of Claude Code before what happens next. */
  begin(items: Item[], log: { file: string; end: number }) {
    this.#items.list.unshift(...items)
    this.#log = log
  }

  /** Show what another program did in the session, such as VS Code. What our own did is shown already. */
  follow() {
    this.#following ??= this.#readOn().finally(() => {
      this.#following = null
    })
    return this.#following
  }

  async #readOn() {
    const isBusy = () => this.state().is !== 'idle' // then all is read when it is done
    const file = this.#log?.file ?? (await findLog(this.session.claude))
    if (!file || isBusy()) {
      return
    }
    const { entries, end } = await readLog(file, this.#log?.end)
    if (isBusy()) {
      return
    }
    this.#log = { file, end }
    for (const entry of entries.filter(({ timestamp }: Any) => Date.parse(timestamp) > this.#lastWork)) {
      take(this.#items, entry)
    }
  }

  /** Go on with the program that an earlier Agent Hub left, and say whether there was one. */
  resume() {
    const program = Program.find(this.#folder)
    if (program) {
      this.#follow(program)
    }
    return program !== null
  }

  /** Send a message. The pictures are addresses that hold the whole picture. */
  send(text: string, pictures: string[] = []) {
    const blocks = pictures.map(picture => {
      const [, type, data] = /^data:(.*?);base64,(.*)$/.exec(picture) ?? []
      return { type: 'image', source: { type: 'base64', media_type: type, data } }
    })
    const words = text ? [{ type: 'text', text }] : []
    const content = blocks.length > 0 ? [...blocks, ...words] : text
    return this.#write({ type: 'user', message: { role: 'user', content } })
  }

  /** Answer a question about a tool, unless it was answered already or the program no longer waits for it. */
  async answer(id: string, { allow, always = false, message = '', answers }: Answer) {
    const item = this.#items.get(id)
    if (!item?.isOpen) {
      return
    }
    const response = allow
      ? {
          behavior: 'allow',
          updatedInput: answers ? { ...item.input, answers } : item.input,
          ...(always && { updatedPermissions: item.always }),
        }
      : { behavior: 'deny', message: message || 'The user does not want this. Ask what they want instead.' }
    this.#tell({
      type: 'control_response',
      response: { subtype: 'success', request_id: item.request, response },
    })
  }

  stop() {
    if (this.#program && this.#isWorking) {
      this.#ask({ subtype: 'interrupt' })
    } else if (this.#background.size > 0) {
      this.#items.add('note', { text: 'Stopped.' })
      this.close()
    }
  }

  /** The mode that the owner chose. It holds until they choose another, also in the next program. */
  setMode(mode: Mode) {
    this.#choose({ subtype: 'set_permission_mode', mode: mode === 'manual' ? 'default' : mode })
  }

  setModel(model: string | null) {
    this.#choose({ subtype: 'set_model', model: model ?? undefined })
  }

  /** End the program. The chat itself can go on later. */
  close() {
    clearTimeout(this.#rest)
    const ending = this.#program
    if (ending) {
      this.#closing ??= new Promise(resolve => {
        ending.once('ended', () => {
          this.#closing = null
          resolve()
        })
      })
      ending.stop()
    }
  }

  /** Agent Hub ends. What is at work goes on, and the rest ends. */
  leave() {
    clearTimeout(this.#rest)
    clearTimeout(this.#news)
    const isIdle = this.#isDone
    if (isIdle) {
      this.close()
    }
    this.#program?.leave()
    if (isIdle) {
      fs.rmSync(this.#folder, { recursive: true, force: true })
    }
  }

  /** Nothing is lost when the program ends now. */
  get #isDone() {
    return this.state().is === 'idle' && !this.#program?.isSending
  }

  get #folder() {
    return path.join(this.home, 'program')
  }

  /** A running program can refuse a choice. Until it agrees, the chat shows what really applies. */
  #choose(request: Message) {
    if (this.#program) {
      this.#ask(request)
    } else {
      this.#chosen(request)
      this.emit('state')
    }
  }

  #chosen({ subtype, mode, model }: Any) {
    if (subtype === 'set_permission_mode') {
      this.session.mode = mode === 'default' ? 'manual' : mode
      this.#current = null
    }
    if (subtype === 'set_model') {
      this.session.model = model ?? null
    }
  }

  async #open() {
    const { rules, claude, limits } = this.#options
    const { mode, model, claude: session, folder } = this.session
    const own = path.join(this.home, 'files')
    fs.mkdirSync(own, { recursive: true, mode: 0o700 })
    const command = [
      ...(await claude()),
      ...['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
      ...['--include-partial-messages', '--permission-prompt-tool', 'stdio', '--permission-mode', mode],
      ...['--add-dir', own, '--allowedTools', `Edit(/${own}/**)`],
      ...(model && model !== 'default' ? ['--model', model] : []),
      ...(session ? ['--resume', session] : []),
      ...['--append-system-prompt', rules()],
    ]
    const env = environment()
    this.#follow(Program.start({ folder: this.#folder, name: this.session.id, command, cwd: folder, env, limits }))
    this.#ask({ subtype: 'initialize' })
  }

  #follow(program: Program) {
    this.#program = program
    this.#isUntouched = false
    this.#requests = 0
    program.on('line', line => this.#line(line))
    program.on('sent', message => this.#sent(message))
    program.on('ended', why => this.#ended(why))
    program.follow()
    this.#answerOthers()
    this.#work(this.#isWorking) // the times count from now on
  }

  /** Send a message, and start the program for it if none runs. */
  #write(message: Message) {
    const sent = this.#starting.then(async () => {
      await this.#closing // a message to a program that is ending would be lost
      if (!this.#program) {
        await this.#open()
      }
      this.#tell(message)
    })
    this.#starting = sent.catch(() => {})
    return sent
  }

  #tell(message: Message) {
    this.#program?.send(message)
    this.#sent(message)
  }

  #ask(request: Message) {
    this.#tell({ type: 'control_request', request_id: `hub-${this.#requests}`, request })
  }

  /** What was sent to the program, now or before a restart. */
  #sent({ type, message, response, request, request_id: id }: Any) {
    if (type === 'user') {
      const sent = sentIn(message.content)
      this.session.name ??= sent.text.trim().split('\n')[0].slice(0, TITLE) || 'Picture'
      this.#items.add('you', sent)
      this.#work(true)
    }
    if (type === 'control_request') {
      this.#requests++
      this.#choices.set(id, request)
      this.#isStopping ||= request.subtype === 'interrupt'
    }
    if (type === 'control_response') {
      this.#others.delete(response.request_id)
      const item = this.#items.get(`ask-${response.request_id}`)
      if (item) {
        this.#items.put({ ...item, isOpen: false, answer: answerOf(response.response) })
        this.emit('state')
      }
    }
  }

  #work(isWorking: boolean) {
    if (this.#isWorking && !isWorking) {
      this.#lastWork = Date.now()
    }
    this.#isWorking = isWorking
    clearTimeout(this.#rest)
    clearTimeout(this.#news)
    if (!isWorking && this.#program) {
      const { rest = REST, patience = PATIENCE } = this.#options
      this.#rest = setTimeout(() => this.#isDone && this.close(), rest).unref()
      if ([...this.#background.values()].includes(true)) {
        this.#news = setTimeout(() => this.#told(), patience).unref()
      }
    }
    this.emit('state')
  }

  /** Claude says what came of the commands that are done, or it had long enough to do so. */
  #told() {
    for (const [task, isDone] of this.#background) {
      if (isDone) {
        this.#background.delete(task)
      }
    }
    if (!this.#isWorking) {
      this.#work(false)
    }
  }

  #ended(why: string) {
    const wasWorking = this.#isWorking
    const words = this.#program?.words()
    this.#program = null
    this.#current = null
    this.#choices.clear()
    this.#others.clear()
    this.#background.clear()
    this.#items.stop()
    if (wasWorking) {
      const text = `Claude Code ended before it was done (${why}).${words ? `\n${words}` : ''}`
      this.#items.add('note', { isError: true, text })
    }
    this.#isStopping = false
    fs.rmSync(this.#folder, { recursive: true, force: true }) // Claude Code has the whole session in its log
    this.#work(false)
  }

  #line(line: string) {
    let message: Any
    try {
      message = JSON.parse(line)
    } catch {
      return // not for us, such as a warning of another program
    }
    switch (message.type) {
      case 'system':
        return this.#system(message)
      case 'stream_event':
        return this.#stream(message)
      case 'assistant': // what a helper writes is for the agent that started it
        return message.parent_tool_use_id ? undefined : this.#items.assistant(message.message)
      case 'user':
        return message.parent_tool_use_id ? undefined : this.#items.results(message.message)
      case 'result':
        return this.#result(message)
      case 'control_request':
        return this.#question(message)
      case 'control_response':
        return this.#reply(message)
      case 'control_cancel_request':
        return this.#withdrawn(message)
    }
  }

  #system(message: Any) {
    if (message.permissionMode) {
      this.#current = message.permissionMode === 'default' ? 'manual' : message.permissionMode
      this.session.claude = message.session_id
      this.emit('state')
    }
    if (message.subtype === 'task_notification') {
      this.#over.add(message.task_id)
    }
    if (message.subtype === 'task_started') {
      this.#over.delete(message.task_id) // it can go on again
      this.#background.set(message.task_id, false)
    }
    if (message.subtype === 'task_notification' && this.#background.has(message.task_id)) {
      if (this.#items.get(message.tool_use_id)?.state === 'running') {
        this.#background.delete(message.task_id) // Claude waited for it, and goes on with its result
        return
      }
      this.#background.set(message.task_id, true) // the news of it comes in an answer of its own
      if (!this.#isWorking) {
        this.#work(false)
      }
    }
  }

  #stream({ event, parent_tool_use_id: helper }: Any) {
    if (helper) {
      return
    }
    if (event.type === 'message_start') {
      this.#message = event.message.id
      if (!this.#isWorking) {
        this.#work(true) // it goes on by itself, for example when a command in the background is done
        this.#told()
      }
    }
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      const id = `${this.#message}-${event.index}`
      const before = this.#items.get(id)?.text ?? ''
      this.#items.put({ id, kind: 'text', isLive: true, message: this.#message, text: before + event.delta.text })
    }
  }

  #result(message: Any) {
    const why = whyFailed(message)
    if (this.#isStopping) {
      this.#items.add('note', { text: 'Stopped.' })
    } else if (why) {
      this.#items.add('note', { isError: true, text: why })
    }
    this.#isStopping = false
    this.#work(false)
  }

  #question({ request_id: request, request: asked }: Any) {
    if (asked.subtype !== 'can_use_tool') {
      this.#others.add(request)
      this.#answerOthers()
      return
    }
    const { tool_name: tool, input, description, decision_reason: reason } = asked
    const kind = ({ AskUserQuestion: 'question', ExitPlanMode: 'plan' } as Record<string, string>)[tool] ?? 'ask'
    // "For this chat" must not write to the settings of the project.
    const always = (asked.permission_suggestions ?? []).map((rule: Rule) => ({ ...rule, destination: 'session' }))
    const about = description ?? describe(tool, input)
    const item = { id: `ask-${request}`, kind, request, tool: nameOf(tool), about, reason, input, always, isOpen: true }
    this.#items.put(item)
    this.emit('state')
  }

  /** While the log is read again, an answer may follow in it. What has none is answered afterwards. */
  #answerOthers() {
    if (this.#program?.isReplaying) {
      return
    }
    for (const request of [...this.#others]) {
      const error = 'Agent Hub does not know this request'
      this.#tell({ type: 'control_response', response: { subtype: 'error', request_id: request, error } })
    }
  }

  /** The program no longer needs the answer, for example because it was stopped. */
  #withdrawn({ request_id: request }: Any) {
    const item = this.#items.get(`ask-${request}`)
    if (item?.isOpen) {
      this.#items.put({ ...item, isOpen: false })
      this.emit('state')
    }
  }

  #reply({ response }: Any) {
    const request = this.#choices.get(response.request_id)
    this.#choices.delete(response.request_id)
    if (response.subtype === 'error') {
      this.#items.add('note', { isError: true, text: response.error })
    } else if (request) {
      this.#chosen(request)
    }
    if (response.response?.models) {
      this.models = modelsOf(response.response)
    }
    this.emit('state') // after an error, the page goes back to what still applies
  }
}
