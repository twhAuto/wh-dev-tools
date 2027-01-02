// A chat with Claude Code, which reads and writes one JSON message per line, as its Agent SDK does.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { openHistory, readLog, take } from '../../extension/lib/history.js'
import { findLog } from '../../extension/lib/hub.js'
import { describe, nameOf, sentIn, whyFailed } from '../../extension/lib/items.js'
import type { Answer, Mode, Model, Rule } from '../shared/types.ts'
import { type Any, Chat, copied } from './chat.ts'
import { keepPicture } from './pictures.ts'
import type { Message } from './program.ts'

const PATIENCE = 30 * 1000 // after a command in the background, how long Claude has to say what came of it

const modelsOf = (reply: Any): Model[] =>
  reply.models.map(({ value, displayName, description }: Any) => ({
    value,
    name: displayName ?? value,
    about: description ?? '',
  }))

const NOTHING = { items: [], later: [], end: 0 } // a log that cannot be read

/** Whether an entry of the log comes from VS Code or a terminal. Our own programs are started as the Agent SDK does. */
const isOther = ({ entrypoint }: Any) => Boolean(entrypoint) && !entrypoint.startsWith('sdk')

/** What the owner answered, from the message that told it to Claude Code. */
const answerOf = ({ behavior, updatedInput, updatedPermissions, message }: Any): Answer => ({
  allow: behavior === 'allow',
  always: Boolean(updatedPermissions),
  message: message ?? '',
  ...(updatedInput?.answers && { answers: updatedInput.answers }),
})

export class ClaudeChat extends Chat {
  protected readonly agent = 'Claude Code'
  #requests = 0
  #over = new Set<string>() // commands and sub-agents that Claude Code says are done or stopped
  #background = new Map<string, boolean>() // commands that go on after the answer, and whether each is done
  #news: NodeJS.Timeout | undefined
  #current: Mode | null = null // the mode that the program reports; an approval can change it until it ends
  #choices = new Map<string, Any>() // new modes and models that the program did not accept yet
  #others = new Set<string>() // what it asked that Agent Hub does not know
  #message = '' // the one that streams in
  #echoes: boolean | null = null // whether the program says which message it takes up; one of an older Agent Hub does not
  #unheard: string[] = [] // the messages that it did not take up yet
  #hasTaken = false // whether it took one up since its last result
  #log: { file: string; end: number } | null = null // of Claude Code, and up to where its entries are shown
  #later: Any[] = [] // what the log said at the start of the time after it
  #loaded = Date.now() // what the log says up to then is shown, or belongs to the session that this one copies

  isOver(task: string) {
    return this.#over.has(task)
  }

  protected get mode() {
    return this.#current ?? this.session.mode
  }

  protected get hasBackground() {
    return this.#background.size > 0
  }

  async load(started?: number) {
    const { claude } = this.session
    this.#loaded = started ?? Date.now()
    const file = await findLog(claude ?? copied(this.session)?.id)
    if (file) {
      // What came after the program started is in the log of the program.
      const { items, later, end } = await openHistory(file, started, keepPicture).catch(() => NOTHING)
      this.all.list.unshift(...items)
      this.#log = claude ? { file, end } : null // what comes next in the other session does not belong here
      this.#later = claude ? later : [] // VS Code can have written beside our program
    }
  }

  protected async readOn() {
    const isBusy = () => this.state().is !== 'idle' // then all is read when it is done
    const file = this.#log?.file ?? (await findLog(this.session.claude))
    if (!file || isBusy()) {
      return false
    }
    const { entries, end } = await readLog(file, this.#log?.end ?? 0)
    if (isBusy()) {
      return false
    }
    this.#log = { file, end }
    let hasMore = false
    const more = () => {
      hasMore = true
    }
    this.on('item', more)
    const isNew = (entry: Any) => {
      const time = Date.parse(entry.timestamp)
      return time > this.lastWork || (isOther(entry) && time > this.#loaded) // they can work at the same time
    }
    for (const entry of [...this.#later.splice(0), ...entries].filter(isNew)) {
      take(this.all, entry)
    }
    this.off('item', more)
    return hasMore
  }

  send(text: string, pictures: string[] = []) {
    const blocks = pictures.map(picture => {
      const [, type, data] = /^data:(.*?);base64,(.*)$/.exec(picture) ?? []
      return { type: 'image', source: { type: 'base64', media_type: type, data } }
    })
    const words = text ? [{ type: 'text', text }] : []
    const content = blocks.length > 0 ? [...blocks, ...words] : text
    return this.write(() => ({ type: 'user', message: { role: 'user', content }, uuid: randomUUID() }))
  }

  async answer(id: string, { allow, always = false, message = '', answers }: Answer) {
    const item = this.all.get(id)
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
    this.tell({
      type: 'control_response',
      response: { subtype: 'success', request_id: item.request, response },
    })
  }

  stop() {
    if (this.program && this.isWorking) {
      this.#ask({ subtype: 'interrupt' })
    } else if (this.#background.size > 0) {
      this.all.add('note', { text: 'Stopped.' })
      this.close()
    }
  }

  setMode(mode: Mode) {
    this.#choose({ subtype: 'set_permission_mode', mode: mode === 'manual' ? 'default' : mode })
  }

  setModel(model: string | null) {
    this.#choose({ subtype: 'set_model', model: model ?? undefined })
  }

  leave() {
    clearTimeout(this.#news)
    super.leave()
  }

  /** A running program can refuse a choice. Until it agrees, the chat shows what really applies. */
  #choose(request: Message) {
    if (this.program) {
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

  protected async open() {
    const { mode, model, claude } = this.session
    const fork = copied(this.session)?.id
    const own = path.join(this.home, 'files')
    fs.mkdirSync(own, { recursive: true, mode: 0o700 })
    this.start([
      ...(await this.options.command()),
      ...['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
      ...['--include-partial-messages', '--replay-user-messages'],
      ...['--permission-prompt-tool', 'stdio', '--permission-mode', mode],
      ...['--add-dir', own, ...this.options.folders(), '--allowedTools', `Edit(/${own}/**)`],
      ...(model && model !== 'default' ? ['--model', model] : []),
      ...(claude ? ['--resume', claude] : fork ? ['--resume', fork, '--fork-session'] : []),
      ...['--append-system-prompt', this.options.rules()],
    ])
    this.#ask({ subtype: 'initialize' })
  }

  #ask(request: Message) {
    this.tell({ type: 'control_request', request_id: `hub-${this.#requests}`, request })
  }

  protected sent({ type, message, uuid, response, request, request_id: id }: Any) {
    if (type === 'user') {
      this.#echoes ??= Boolean(uuid)
      if (this.#echoes) {
        this.#unheard.push(uuid)
      }
      this.said(sentIn(message.content))
    }
    if (type === 'control_request') {
      this.#requests++
      this.#choices.set(id, request)
      this.isStopping ||= request.subtype === 'interrupt'
    }
    if (type === 'control_response') {
      this.#others.delete(response.request_id)
      const item = this.all.get(`ask-${response.request_id}`)
      if (item) {
        this.all.put({ ...item, isOpen: false, answer: answerOf(response.response) })
        this.emit('state')
      }
    }
  }

  protected work(isWorking: boolean) {
    clearTimeout(this.#news)
    if (!isWorking && this.program && [...this.#background.values()].includes(true)) {
      this.#news = setTimeout(() => this.#told(), this.options.patience ?? PATIENCE).unref()
    }
    super.work(isWorking)
  }

  /** Claude says what came of the commands that are done, or it had long enough to do so. */
  #told() {
    for (const [task, isDone] of this.#background) {
      if (isDone) {
        this.#background.delete(task)
      }
    }
    if (!this.isWorking) {
      this.work(false)
    }
  }

  protected forget() {
    this.#requests = 0
    this.#current = null
    this.#echoes = null
    this.#unheard = []
    this.#hasTaken = false
    this.#choices.clear()
    this.#others.clear()
    this.#background.clear()
  }

  protected line(message: Any) {
    switch (message.type) {
      case 'system':
        return this.#system(message)
      case 'stream_event':
        return this.#stream(message)
      case 'assistant': // what a helper writes is for the agent that started it
        return message.parent_tool_use_id ? undefined : this.all.assistant(message.message)
      case 'user':
        if (message.isReplay) {
          return this.#taken(message.uuid)
        }
        return message.parent_tool_use_id ? undefined : this.all.results(message.message)
      case 'result':
        return this.#result(message)
      case 'control_request':
        return this.#question(message)
      case 'control_response':
        return this.#reply(message)
      case 'control_cancel_request':
        return this.withdraw(`ask-${message.request_id}`)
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
      if (this.all.get(message.tool_use_id)?.state === 'running') {
        this.#background.delete(message.task_id) // Claude waited for it, and goes on with its result
        return
      }
      this.#background.set(message.task_id, true) // the news of it comes in an answer of its own
      if (!this.isWorking) {
        this.work(false)
      }
    }
  }

  #stream({ event, parent_tool_use_id: helper }: Any) {
    if (helper) {
      return
    }
    if (event.type === 'message_start') {
      this.#message = event.message.id
      if (!this.isWorking) {
        this.work(true) // it goes on by itself, for example when a command in the background is done
        this.#told()
      }
    }
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      const id = `${this.#message}-${event.index}`
      const before = this.all.get(id)?.text ?? ''
      this.all.put({ id, kind: 'text', isLive: true, message: this.#message, text: before + event.delta.text })
    }
  }

  #taken(uuid: string) {
    this.#hasTaken = true
    this.#unheard = this.#unheard.filter(one => one !== uuid)
  }

  /** A turn is over. A message that came during its last answer waits for a turn of its own. */
  #result(message: Any) {
    if (message.num_turns === 0 && !this.#hasTaken) {
      this.#unheard.shift() // a hook of the owner refused it, and then Claude does not say that it took it up
    }
    this.#hasTaken = false
    const why = whyFailed(message)
    if (this.isStopping) {
      this.all.add('note', { text: 'Stopped.' })
    } else if (why) {
      this.all.add('note', { isError: true, text: why })
    }
    this.isStopping = false
    this.work(this.#unheard.length > 0)
  }

  #question({ request_id: request, request: asked }: Any) {
    if (asked.subtype !== 'can_use_tool') {
      this.#others.add(request)
      this.answerOthers()
      return
    }
    const { tool_name: tool, input, description, decision_reason: reason } = asked
    const kind = ({ AskUserQuestion: 'question', ExitPlanMode: 'plan' } as Record<string, string>)[tool] ?? 'ask'
    // "For this chat" must not write to the settings of the project.
    const always = (asked.permission_suggestions ?? []).map((rule: Rule) => ({ ...rule, destination: 'session' }))
    const about = description ?? describe(tool, input)
    const item = { id: `ask-${request}`, kind, request, tool: nameOf(tool), about, reason, input, always, isOpen: true }
    this.all.put(item)
    this.emit('state')
  }

  /** While the log is read again, an answer may follow in it. What has none is answered afterwards. */
  protected answerOthers() {
    if (this.program?.isReplaying) {
      return
    }
    for (const request of [...this.#others]) {
      const error = 'Agent Hub does not know this request'
      this.tell({ type: 'control_response', response: { subtype: 'error', request_id: request, error } })
    }
  }

  #reply({ response }: Any) {
    const request = this.#choices.get(response.request_id)
    this.#choices.delete(response.request_id)
    if (response.subtype === 'error') {
      this.all.add('note', { isError: true, text: response.error })
    } else if (request) {
      this.#chosen(request)
    }
    if (response.response?.models) {
      this.models = modelsOf(response.response)
    }
    this.emit('state') // after an error, the page goes back to what still applies
  }
}
