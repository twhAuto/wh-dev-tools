// A chat with Antigravity or Grok. Both speak the Agent Client Protocol, which is JSON-RPC in lines. Each
// keeps what was said by itself, and says it again when Agent Hub opens the session.
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

import { Items, answerIn, describe, pictureIn, textOf } from '../../extension/lib/items.js'
import { modeFor } from '../shared/modes.ts'
import type { Agent, Answer, Input, Item, Mode, Model } from '../shared/types.ts'
import { type Any, type Options, unread } from './chat.ts'
import { ask, talk } from './computer.ts'
import { keepPicture } from './pictures.ts'
import { type Asked, RpcChat, given } from './rpc.ts'

type Kind = {
  name: string
  /** What follows the command that starts it. */
  start: (mode: Mode) => string[]
  /** How it hears the rules of the session, and where it may work beside the folder in which it starts. */
  more: (rules: string, folders: string[]) => object
  /** Its names for the modes, or null when it only hears the mode at its start. */
  modes: Partial<Record<Mode, string>> | null
}
const KINDS: Partial<Record<Agent, Kind>> = {
  antigravity: {
    name: 'Antigravity',
    start: () => ['acp'],
    more: (rules, folders) => ({
      _meta: { antigravity: { systemPrompt: { append: rules } } },
      additionalDirectories: folders,
    }),
    modes: { manual: 'default', acceptEdits: 'accept-edits', plan: 'plan', auto: 'auto' },
  },
  grok: {
    name: 'Grok',
    start: mode => ['--permission-mode', mode === 'auto' ? 'auto' : 'default', 'agent', '--no-leader', 'stdio'],
    more: rules => ({ _meta: { rules } }),
    modes: null,
  },
}

const MODE = 'agent-hub/mode' // what the program was started with, for the next Agent Hub
const able = { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
const hello = (mode: Mode) => ({
  ...{ protocolVersion: 1, clientCapabilities: able, clientInfo: { name: 'agent-hub', version: '1' } },
  _meta: { [MODE]: mode },
})
const HELLO = { jsonrpc: '2.0', id: 'hello', method: 'initialize', params: hello('manual') }
const SHOWN = 200 // how many steps and messages of earlier are shown
const SOON = 50 // milliseconds

/** The models of Grok, which it names before any session. */
export const readGrokModels = async (command: string): Promise<Model[]> => {
  const { models } = await talk([command, ...KINDS.grok!.start('manual')], HELLO, line => {
    const { id, result } = JSON.parse(line)
    return id === HELLO.id ? { models: result._meta.modelState.availableModels } : undefined
  })
  return models.map(({ modelId, name, description }: Any) => ({ value: modelId, name, about: description ?? '' }))
}

/** The models of Antigravity: a line for each, with its name after a tab. */
export const readAntigravityModels = async (command: string): Promise<Model[]> => {
  const { stdout } = await ask([command, 'models'])
  const lines = stdout.split('\n').map(line => line.split('\t'))
  return lines.filter(([, name]) => name).map(([value, name]) => ({ value, name: name.trim(), about: '' }))
}

const TOOLS: Record<string, string> = {
  ...{ execute: 'Bash', edit: 'Edit', read: 'Read', search: 'Search', fetch: 'Web', delete: 'Delete', move: 'Move' },
}
/** Parts of a command that say nothing to the owner. */
const NOISE = ['variant', 'description', 'toolSummary', 'WaitMsBeforeAsync', 'NotificationTimeoutSeconds']

const signed = (sign: '+' | '-', text: string) =>
  text
    ? text
        .replace(/\n$/, '')
        .split('\n')
        .map(line => sign + line)
    : []

/** What a step does, in full: a command, the changes in files, or what the agent said about it. */
const inputOf = ({ rawInput, content }: Any): Input => {
  const { command, CommandLine = command, ...rest } = rawInput ?? {}
  if (CommandLine !== undefined) {
    const more = Object.entries(given(rest)).filter(([name, one]) => one !== false && !NOISE.includes(name))
    return { command: CommandLine, ...Object.fromEntries(more) }
  }
  const changes = (content ?? []).filter(({ type }: Any) => type === 'diff')
  return changes.length > 0
    ? {
        changes: changes.map(({ path, oldText, newText }: Any) => ({
          path,
          diff: [...signed('-', oldText ?? ''), ...signed('+', newText)].join('\n'),
        })),
      }
    : (rawInput ?? {})
}

/** One line that says what a step does. */
const aboutOf = ({ rawInput = {}, title = '', locations }: Any, input: Input, folder: string) => {
  const { command, changes } = input as { command?: string; changes?: { path: string }[] }
  const description = rawInput.description ?? rawInput.toolSummary
  const files = changes?.map(({ path }) => path) ?? locations?.map(({ path }: Any) => path) ?? []
  const about = command ? describe('Bash', { command, description }) : files.join(', ') || title.replaceAll('`', '')
  return about.replaceAll(`${folder}/`, '')
}

const itemOf = (step: Any, folder: string): Item => {
  const { toolCallId: id, kind, name, title, status, content, rawOutput } = step
  const input = inputOf(step)
  const isOver = status === 'completed' || status === 'failed'
  const said = (content ?? []).filter(({ type }: Any) => type === 'content').map((one: Any) => one.content)
  const { result, pictures } = isOver ? answerIn(said, keepPicture) : {}
  return {
    ...{ id, kind: 'tool', tool: TOOLS[kind] ?? name ?? title?.split(' ')[0] ?? 'Step', input },
    about: aboutOf(step, input, folder),
    state: !isOver ? 'running' : status === 'failed' || rawOutput?.exit_code ? 'failed' : 'done',
    ...given({ result: result || null, pictures }),
  }
}

/** Takes what an agent says about its work into the items of a chat. */
class Steps {
  #items: Any
  #folder: string
  #known = new Map<string, Any>() // all that was said about each step; what is new comes alone

  constructor(items: Any, folder: string) {
    this.#items = items
    this.#folder = folder
  }

  know(step: Any) {
    const all = { ...this.#known.get(step.toolCallId), ...given(step) }
    this.#known.set(step.toolCallId, all)
    return all
  }

  /** Returns the step that it was about. */
  take(update: Any) {
    const last = this.#items.list.at(-1)
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const { content, messageId: message } = update
        const isMore = last?.isLive && last.message === message
        const text = (isMore ? last.text : '') + textOf([content])
        if (text.trim()) {
          isMore ? this.#items.put({ ...last, text }) : this.#items.add('text', { isLive: true, text, message })
        }
        return null
      }
      case 'tool_call':
      case 'tool_call_update': {
        const item = itemOf(this.know(update), this.#folder)
        this.#items.put(item)
        return item as Extract<Item, { kind: 'tool' }>
      }
      default:
        return null
    }
  }

  /** What the owner sent, when the session is read again. Pictures come before the words that they belong to. */
  sent({ content }: Any) {
    const last = this.#items.list.at(-1)
    const before = last?.kind === 'you' && !last.text ? last : { text: '' }
    const pictures = [...(before.pictures ?? []), ...pictureIn(content)]
    const item = { text: content.text ?? '', ...(pictures.length > 0 && { pictures }) }
    before.id ? this.#items.put({ ...before, ...item }) : this.#items.add('you', item)
  }
}

/** What was said before the program that runs now. The agent also says again what that one heard. */
const beforeThat = (all: Item[], now: Item[]) => {
  const isYou = (item: Item) => item.kind === 'you'
  const own = now.filter(isYou)
  const last = own.length > 0 ? all.filter(isYou).slice(-own.length) : []
  const first = last.find(({ text }) => text === own[0].text)
  return first ? all.slice(0, all.indexOf(first)) : all
}

export class AcpChat extends RpcChat {
  protected readonly agent: string
  #kind: Kind
  #steps: Steps
  #prompts = 0 // the messages that the agent has not answered yet
  #used: string | null = null // the model that answers when the owner chose none
  #mode: Mode | null = null // the one that the program has

  constructor(options: Options) {
    super(options)
    this.#kind = KINDS[options.session.agent]!
    this.agent = this.#kind.name
    this.#steps = new Steps(this.all, options.session.folder)
  }

  get #id() {
    return this.session.thread?.id
  }

  protected get model() {
    return this.session.model ?? this.#used
  }

  /** The agent says again what happened in the session. It asks no model for this. */
  async load() {
    const { thread, folder: cwd } = this.session
    if (!thread) {
      return // nothing was said yet
    }
    const items: Any = new (Items as Any)()
    const steps = new Steps(items, cwd)
    const open = { sessionId: thread.id, cwd, mcpServers: [] }
    let why: string | null = null
    try {
      await talk([...(await this.options.command()), ...this.#kind.start('manual')], HELLO, (line, say) => {
        const { id, method, params, result, error } = JSON.parse(line)
        if (id === HELLO.id) {
          say({ jsonrpc: '2.0', id: 'load', method: 'session/load', params: open })
        }
        if (method === 'session/update') {
          const { update } = params
          update.sessionUpdate === 'user_message_chunk' ? steps.sent(update) : steps.take(update)
        }
        if (id === 'load' && error) {
          why = error.message
        }
        this.#used = result?.models?.currentModelId ?? this.#used
        return id === 'load' || undefined
      })
      items.stop() // what was not done then is not going on now
    } catch (error) {
      why = (error as Error).message
    }
    const before = beforeThat(items.list, this.items).slice(-SHOWN)
    this.all.list.unshift(...before, ...(why === null ? [] : [unread(why)]))
  }

  /** Nobody else goes on with these sessions. */
  protected async readOn() {
    return false
  }

  protected async refused({ params }: Asked) {
    const isOver = () => this.#prompts === 0 || this.all.get(params.toolCall.toolCallId)?.state !== 'running'
    while (this.program && !isOver()) {
      await wait(SOON)
    }
  }

  async send(text: string, pictures: string[] = []) {
    if (this.state().is === 'waiting') {
      throw new Error(`${this.agent} takes no message before its question is answered.`)
    }
    const images = pictures.map(picture => {
      const [, mimeType, data] = /^data:(.*?);base64,(.*)$/.exec(picture) ?? []
      return { type: 'image', mimeType, data }
    })
    if (this.program && !this.#kind.modes && this.#mode !== this.session.mode && this.isDone) {
      this.close() // the next program hears the new mode
    }
    const prompt = [...images, ...(text ? [{ type: 'text', text }] : [])]
    await this.write(() => this.call('session/prompt', { sessionId: this.#id, prompt }))
  }

  stop() {
    if (this.#prompts > 0) {
      for (const [item, { id }] of this.asked) {
        if (this.all.get(item)?.isOpen) {
          this.tell({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } })
        }
      }
      this.tell({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.#id } })
    } else if (this.isWorking || this.hasBackground) {
      this.isStopping = true // it has not begun, or only a command goes on
      this.close()
    }
  }

  setMode(mode: Mode) {
    if (modeFor(this.session.agent, mode) !== mode) {
      throw new Error(`${this.agent} has no such mode.`)
    }
    if (!this.#kind.modes && !this.isDone) {
      throw new Error(`${this.agent} cannot change the mode during its work. Stop it first, or wait until it is done.`)
    }
    this.session.mode = mode
    if (this.program && this.#id) {
      this.#tellMode()
    }
    this.emit('state')
  }

  #tellMode() {
    const modeId = this.#kind.modes?.[this.session.mode]
    if (modeId) {
      this.tell(this.call('session/set_mode', { sessionId: this.#id, modeId }))
    }
  }

  /** The choice holds at once. If the agent refuses it, the chat says so and shows what really applies. */
  setModel(model: string | null) {
    this.session.model = model
    if (model && this.program && this.#id) {
      this.tell(this.call('session/set_model', { sessionId: this.#id, modelId: model }))
    }
    this.emit('state')
  }

  protected async open() {
    const command = await this.options.command()
    const { folder: cwd, mode } = this.session
    const own = path.join(this.home, 'files')
    await fs.mkdir(own, { recursive: true, mode: 0o700 })
    const session = { cwd, mcpServers: [], ...this.#kind.more(this.options.rules(), [own, ...this.options.folders()]) }
    this.start([...command, ...this.#kind.start(mode)])
    await this.request('initialize', hello(mode))
    await (this.#id
      ? this.request('session/resume', { sessionId: this.#id, ...session })
      : this.request('session/new', session))
    this.#tellMode()
    if (this.session.model) {
      this.setModel(this.session.model)
    }
  }

  protected asks(method: string, params: Any) {
    switch (method) {
      case 'initialize':
        this.#mode = params._meta?.[MODE] ?? null
        return
      case 'session/prompt': {
        this.#prompts++
        const pictures = params.prompt.flatMap(pictureIn)
        const text = params.prompt.find((one: Any) => one.type === 'text')?.text ?? ''
        return this.said({ text, ...(pictures.length > 0 && { pictures }) })
      }
      case 'session/cancel':
        this.isStopping = true
    }
  }

  protected forget(why: string) {
    super.forget(why)
    this.#prompts = 0
    this.#mode = null
  }

  protected heard(method: string, params: Any) {
    if (method !== 'session/update' || params.sessionId !== this.#id) {
      return
    }
    const item = this.#steps.take(params.update)
    if (item) {
      item.state === 'running' ? this.running.add(item.id) : this.running.delete(item.id)
      if (!this.isWorking) {
        this.work(false) // a command that went on after the answer is done
      }
    }
  }

  protected replied(method: string, params: Any, result: Any, error: Any) {
    if (method === 'session/new' && result) {
      this.session.thread = { id: result.sessionId, log: null }
    }
    this.#used = result?.models?.currentModelId ?? this.#used
    if (method === 'session/set_model' && error && this.session.model === params.modelId) {
      this.session.model = null
    }
    if (error && this.#id) {
      const more = typeof error.data === 'string' ? ` (${error.data})` : ''
      this.all.add('note', { isError: true, text: `${error.message}${more}` })
    }
    if (method === 'session/prompt') {
      this.#answered(result?.stopReason)
    }
    this.emit('state')
  }

  /** A message is answered. When another one came during the work, that one still is not. */
  #answered(why: string | undefined) {
    this.#prompts--
    const ENDS: Record<string, string> = {
      refusal: `${this.agent} does not want to answer this.`,
      max_tokens: 'The answer was too long, and ended here.',
      max_turn_requests: 'It took too many steps, and ended here. Write a message to go on.',
    }
    if (this.isStopping || why === 'cancelled') {
      this.running.clear()
      this.all.stop()
    }
    if (this.isStopping) {
      this.all.add('note', { text: 'Stopped.' })
    } else if (why && ENDS[why]) {
      this.all.add('note', { isError: true, text: ENDS[why] })
    }
    this.isStopping = false
    if (this.#prompts === 0) {
      this.work(false)
    }
  }

  /** They must see everything that they allow. */
  protected show({ method, params }: Asked) {
    if (method !== 'session/request_permission') {
      return null
    }
    const step = this.#steps.know(params.toolCall)
    const input = inputOf(step)
    const { tool } = itemOf(step, this.session.folder) as Extract<Item, { kind: 'tool' }>
    const about = input.changes ? '' : aboutOf(step, input, this.session.folder) // a change names its files
    const always = wholeChat(params.options)
    return { tool, about, input, always: always ? [{ type: always.name.replace(/^Yes, (and )?/, '') }] : [] }
  }

  protected resultOf({ params: { options } }: Asked, { allow, always }: Answer) {
    const all = always ? wholeChat(options) : null
    const kinds = allow ? ['allow_once'] : ['reject_once', 'reject_always']
    const option = all ?? options.find(({ kind }: Any) => kinds.includes(kind))
    return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
  }

  protected answerOf({ params: { options } }: Asked, { outcome }: Any): Answer {
    const { kind = '' } = options.find(({ optionId }: Any) => optionId === outcome.optionId) ?? {}
    return { allow: kind.startsWith('allow'), always: kind === 'allow_always' }
  }
}

/** The choice that allows something until the session ends. One that could last longer is not offered. */
const wholeChat = (options: Any[]) =>
  options.find(({ kind, name, optionId }) => kind === 'allow_always' && /session/i.test(`${name} ${optionId}`))
