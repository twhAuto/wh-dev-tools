// A chat with Codex, which speaks JSON-RPC in lines as `codex app-server`. Codex knows all that was said in
// the session, keeps it in its own log, and can open it again in a terminal.
import fs from 'node:fs/promises'
import path from 'node:path'

import { answerIn, cut, describe, withoutShell } from '../../extension/lib/items.js'
import type { Answer, Input, Item, Mode, Model } from '../shared/types.ts'
import { type Any, copied, unread } from './chat.ts'
import { programsWithFile, talk } from './computer.ts'
import { keepPicture } from './pictures.ts'
import { type Asked, RpcChat, given } from './rpc.ts'

/** How every talk with Codex starts. */
export const HELLO = { method: 'initialize', params: { clientInfo: { name: 'agent-hub', version: '1' } } }
const TURNS = 20 // how many earlier messages are read, with all that Codex did for each
const SHOWN = 80
const AGAIN = 5000 // milliseconds between two looks at what another program does; each starts Codex for a moment
/** When Codex asks. Either way, its commands can only change files in the project without an approval. */
const ASKS: Partial<Record<Mode, string>> = { manual: 'untrusted', auto: 'on-request' }
const WRITABLE = 'sandbox_workspace_write.writable_roots' // the setting that names more folders
const REQUEST = '## My request for Codex:' // VS Code puts what is open there before this line

/** Ask Codex several things at once, without a message to a model. */
const askAll = async (command: string[], asks: Record<string, [string, object]>) => {
  const found: Record<string, Any> = {}
  await talk([...command, 'app-server'], { id: 'hello', ...HELLO }, (line, say) => {
    const message = JSON.parse(line)
    if (message.id === 'hello') {
      say({ method: 'initialized' })
      Object.entries(asks).forEach(([id, [method, params]]) => say({ id, method, params }))
    } else if (message.id in asks) {
      found[message.id] = message
    }
    return Object.keys(found).length === Object.keys(asks).length || undefined
  })
  return found
}

export const readCodexModels = async (command: string[]): Promise<Model[]> => {
  const { models } = await askAll(command, { models: ['model/list', {}] })
  return models.result.data
    .filter(({ hidden }: Any) => !hidden)
    .map((one: Any) => ({
      ...{ value: one.model, name: one.displayName, about: one.description ?? '' },
      effort: one.defaultReasoningEffort,
    }))
}

/** What the owner sent: the words, and the pictures that the page can show. */
const sentTo = (content: Any[]) => {
  const isFile = ({ type }: Any) => type === 'localImage'
  const words = content.map(one => one.text ?? (one.path && !isFile(one) ? `[${one.path}]` : '')).filter(Boolean)
  const pictures = content.flatMap(one => (isFile(one) ? [one.path] : /^data:image\//.test(one.url) ? [one.url] : []))
  return { text: words.join('\n').split(REQUEST).at(-1)!.trim(), ...(pictures.length > 0 && { pictures }) }
}

/** What the chat shows of a step of Codex, or null for what says nothing to the owner. */
export const itemOf = (step: Any, folder: string, isRunning = false): Item | null => {
  const { id, type, status, exitCode, error, success } = step
  const hasFailed = Boolean(exitCode || error || success === false || ['failed', 'declined'].includes(status))
  type Answered = { result?: string; pictures?: string[] }
  const use = (
    tool: string,
    input: Input,
    about = describe(tool, input),
    { result, pictures }: Answered = {},
  ): Item => ({
    ...{ id, kind: 'tool', tool, about: about.replaceAll(`${folder}/`, ''), input },
    state: isRunning ? 'running' : hasFailed ? 'failed' : 'done',
    ...given({ result: result || null, pictures }),
  })
  switch (type) {
    case 'userMessage':
      return { id, kind: 'you', ...sentTo(step.content) }
    case 'agentMessage':
    case 'plan':
      return step.text.trim() ? { id, kind: 'text', text: step.text } : null
    case 'commandExecution': {
      const { command, aggregatedOutput } = step
      const about = describe('Bash', { command: withoutShell(command) })
      return use('Bash', { command }, about, { result: cut(aggregatedOutput ?? '') })
    }
    case 'fileChange':
      return use('Edit', { changes: step.changes }, step.changes.map(({ path }: Any) => path).join(', '))
    case 'mcpToolCall':
      return use(
        `${step.server}: ${step.tool}`,
        step.arguments ?? {},
        undefined,
        error ? { result: cut(error.message ?? '') } : answerIn(step.result?.content, keepPicture),
      )
    case 'dynamicToolCall':
      return use(step.tool, step.arguments ?? {})
    case 'collabAgentToolCall': {
      const { tool, prompt, model } = step
      return use('Sub-agent', given({ tool, prompt, model }), (prompt ?? tool).split('\n')[0].slice(0, 200))
    }
    case 'webSearch':
      return use('Web search', given({ query: step.query }))
    case 'imageView':
      return use('Look at a picture', { path: step.path }, undefined, { pictures: [step.path] })
    case 'imageGeneration':
      return use('Make a picture', given({ path: step.savedPath, prompt: step.revisedPrompt }), undefined, {
        ...(step.savedPath && { pictures: [step.savedPath] }),
      })
    case 'contextCompaction':
      return { id, kind: 'note', text: 'Codex shortened what it remembers of this session.' }
    default:
      return null
  }
}

export class CodexChat extends RpcChat {
  protected readonly agent = 'Codex'
  #changes = new Map<string, Any[]>() // what each step wants to change in files, also those of sub-agents
  #turn: string | null = null // the one at work
  #turns = new Map<string, boolean>() // those of the program, and whether each is done
  #own = new Set<string>() // the turns of our own programs, which are shown from what those said
  #seen = new Set<string>() // the items of the other turns
  #used: string | null = null // the model of the last message
  #read = { changed: 0, at: 0 } // how new the log was when it was last read, and when that was

  /** The session with what was said before: this one, or until its first message the one that it copies. */
  get #thread() {
    return this.session.thread ?? copied(this.session)
  }

  /** Whether there is a turn that is not done, or a message that has none yet. */
  get #isAtWork() {
    return this.isAsking('turn/start') || [...this.#turns.values()].includes(false)
  }

  protected get model() {
    return this.session.model ?? this.#used
  }

  async load() {
    if (!this.#thread) {
      return // nothing was said yet
    }
    try {
      const items = await this.#readLog()
      items.forEach((item: Item) => this.#seen.add(item.id))
      this.all.list.unshift(...items.slice(-SHOWN))
    } catch (error) {
      this.all.list.unshift(unread((error as Error).message))
    }
  }

  protected async readOn() {
    const changed = (await fs.stat(this.session.thread?.log ?? '').catch(() => null))?.mtimeMs ?? 0
    const isNew = changed > this.#read.changed && Date.now() - this.#read.at > AGAIN
    if (!isNew || this.state().is !== 'idle') {
      return false
    }
    const items = await this.#readLog()
    if (this.state().is !== 'idle') {
      return false // it is read again when this is done
    }
    const isOther = (item: Item) => {
      const shown = this.all.get(item.id)
      return shown ? JSON.stringify(shown) !== JSON.stringify(item) : !this.#seen.has(item.id)
    }
    const more = items.filter(isOther)
    for (const item of more) {
      this.#seen.add(item.id)
      this.all.put(item)
    }
    return more.length > 0
  }

  /** What was said in the turns of other programs. Codex reads its own log for this, and asks no model. */
  async #readLog() {
    const { id: threadId, log } = this.#thread!
    this.#read = { changed: (await fs.stat(log ?? '').catch(() => null))?.mtimeMs ?? 0, at: Date.now() }
    const { thread, turns } = await askAll(await this.options.command(), {
      thread: ['thread/read', { threadId }],
      turns: ['thread/turns/list', { threadId, limit: TURNS, itemsView: 'full' }],
    })
    if (!turns.result) {
      throw new Error(turns.error.message)
    }
    if (!this.program) {
      this.#used = thread.result?.thread.model ?? this.#used
    }
    const isOpen = log !== null && programsWithFile(log, this.folder).length > 0
    return turns.result.data.reverse().flatMap((turn: Any) => this.#itemsOf(turn, isOpen))
  }

  /** The names of steps are only unique within their turn. */
  #itemsOf(turn: Any, isOpen: boolean): Item[] {
    if (this.#own.has(turn.id)) {
      return []
    }
    const items = turn.items.flatMap((step: Any) => {
      const isOn = step.status === 'inProgress'
      const item = itemOf({ ...step, id: `${turn.id}/${step.id}` }, this.session.folder, isOn && isOpen)
      return item ? [isOn && !isOpen ? { ...item, state: 'stopped' } : item] : []
    })
    const why = turn.status === 'failed' && turn.error?.message
    return why ? [...items, { id: `${turn.id}/why`, kind: 'note', isError: true, text: why }] : items
  }

  send(text: string, pictures: string[] = []) {
    const input = [
      ...pictures.map(url => ({ type: 'image', url })),
      ...(text ? [{ type: 'text', text, text_elements: [] }] : []),
    ]
    return this.write(() => {
      const { mode, model } = this.session
      const effort = this.models.find(({ value }) => value === model)?.effort // the last one may not suit it
      const other = model && model !== this.#used ? given({ model, effort }) : {}
      const asks = { approvalPolicy: ASKS[mode] }
      this.session.model = null // Codex remembers it from now on
      return this.call('turn/start', { threadId: this.#thread!.id, input, ...asks, ...other })
    })
  }

  stop() {
    if (this.#turn) {
      this.tell(this.call('turn/interrupt', { threadId: this.#thread!.id, turnId: this.#turn }))
    } else if (this.isWorking) {
      this.isStopping = true // it has not begun, and the program is all there is to stop
      this.close()
    } else if (this.hasBackground) {
      this.all.add('note', { text: 'Stopped.' })
      this.close()
    }
  }

  /** Codex gets the mode and the model with each message. */
  setMode(mode: Mode) {
    if (!ASKS[mode]) {
      throw new Error('Codex has no such mode.')
    }
    this.session.mode = mode
    this.emit('state')
  }

  setModel(model: string | null) {
    this.session.model = model === this.#used ? null : model
    this.emit('state')
  }

  protected async open() {
    const command = await this.options.command()
    const { folder: cwd, mode, from, thread } = this.session
    const own = path.join(this.home, 'files')
    await fs.mkdir(own, { recursive: true, mode: 0o700 })
    // The owner gets every question, whatever the settings of Codex say.
    const rights = { approvalPolicy: ASKS[mode], approvalsReviewer: 'user', sandbox: 'workspace-write' }
    const config = { [WRITABLE]: [own, ...this.options.folders()] }
    const more = from ? {} : { developerInstructions: this.options.rules(), config }
    this.start([...command, 'app-server'])
    this.tell(this.call(HELLO.method, HELLO.params))
    this.tell({ method: 'initialized' })
    const before = copied(this.session)
    const old = thread ?? before
    const method = thread ? 'thread/resume' : before ? 'thread/fork' : 'thread/start'
    await this.request(method, { ...(old && { threadId: old.id, excludeTurns: true }), cwd, ...rights, ...more })
  }

  protected asks(method: string, params: Any) {
    if (method === 'turn/start') {
      this.#used = params.model ?? this.#used
      this.said(sentTo(params.input))
    }
    if (method === 'turn/interrupt') {
      this.isStopping = true
    }
  }

  protected forget(why: string) {
    super.forget(why)
    this.#turn = null
    this.#turns.clear()
    this.#changes.clear()
  }

  protected heard(method: string, params: Any) {
    if (method === 'serverRequest/resolved') {
      return this.withdraw(this.itemFor(params.requestId) ?? '')
    }
    if (method === 'item/started' && params.item.type === 'fileChange') {
      this.#changes.set(params.item.id, params.item.changes)
    }
    if (params?.threadId !== this.#thread?.id) {
      return // what a sub-agent does is for the agent that started it
    }
    switch (method) {
      case 'turn/started':
        this.#turn = params.turn.id
        this.#turns.set(params.turn.id, false)
        this.#own.add(params.turn.id)
        return this.work(true)
      case 'turn/completed':
        return this.#completed(params.turn)
      case 'item/agentMessage/delta': {
        const before = this.all.get(params.itemId)?.text ?? ''
        return this.all.put({ id: params.itemId, kind: 'text', isLive: true, text: before + params.delta })
      }
      case 'item/started':
        return this.#step(params.item, true)
      case 'item/completed':
        return this.#step(params.item, false)
    }
  }

  #step(step: Any, isRunning: boolean) {
    const item = step.type === 'userMessage' ? null : itemOf(step, this.session.folder, isRunning)
    if (!item) {
      return // what the owner sent is shown already
    }
    if (isRunning && item.kind === 'tool') {
      this.running.add(item.id)
    } else {
      this.running.delete(item.id)
    }
    this.all.put(item)
    if (!this.isWorking) {
      this.work(false) // a command that went on after the answer is done
    }
  }

  #completed({ id, status, error }: Any) {
    this.#turn = null
    this.#turns.set(id, true)
    if (status !== 'completed') {
      this.running.clear()
      this.all.stop()
      const isFailed = status === 'failed'
      const text = isFailed ? (error?.message ?? 'Codex ended before it was done.') : 'Stopped.'
      this.all.add('note', { text, ...(isFailed && { isError: true }) })
    }
    this.isStopping = false
    this.work(this.#isAtWork)
  }

  protected replied(method: string, _params: Any, result: Any, error: Any) {
    if (/^thread\/(start|fork)$/.test(method) && result) {
      this.session.thread = { id: result.thread.id, log: result.thread.path }
      this.#used = result.model
      this.emit('state')
    }
    if (method === 'turn/start' && result) {
      const { id } = result.turn // a message during a turn can join it
      this.#turns.set(id, this.#turns.get(id) ?? false)
      this.work(this.#isAtWork)
    }
    if (method === 'thread/resume') {
      this.#used ??= result?.model ?? null
      return // when it failed, the message goes back to the owner with the reason
    }
    if (method === 'turn/interrupt' && error) {
      this.isStopping = false // it was done already
    } else if (error && this.session.thread) {
      this.all.add('note', { isError: true, text: error.message })
      this.work(this.#isAtWork)
    }
  }

  /** What the owner sees of a question. They must see everything that they allow. */
  protected show({ method, params }: Asked) {
    const reason = params.reason ?? undefined
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const { command, cwd, kind, networkApprovalContext: network, additionalPermissions: access } = params
        const place = cwd === this.session.folder ? null : cwd
        const other = kind === 'command' ? null : kind
        const net = network ? `${network.protocol}://${network.host}` : 'Codex did not say which command.'
        const about = command ? withoutShell(command) : net
        return {
          ...{ tool: 'Bash', about: describe('Bash', { command: about }), reason },
          always: [{ type: 'this command' }],
          input: { command: command ?? '', ...given({ cwd: place, kind: other, network, access }) },
        }
      }
      case 'item/fileChange/requestApproval': {
        const changes = this.#changes.get(params.itemId) ?? []
        if (changes.length === 0) {
          const text = 'Codex wanted to change files and did not say which, so Agent Hub did not allow it.'
          this.all.add('note', { isError: true, text })
          return null
        }
        const input = given({ changes, 'May then change everything in': params.grantRoot })
        return { tool: 'Edit', about: '', reason, input, always: [{ type: 'these files' }] } // it names its files
      }
      case 'item/permissions/requestApproval': {
        const input = given(params.permissions)
        return { tool: 'more access', about: '', reason, input, always: [{ type: 'this access' }] }
      }
      case 'item/tool/requestUserInput': {
        const questions = params.questions.map(({ question, options }: Any) => ({ question, options: options ?? [] }))
        return { kind: 'question' as const, tool: 'question', about: '', input: { questions } }
      }
      case 'mcpServer/elicitation/request': {
        const { serverName: tool, message: about, url, _meta: more, requestedSchema } = params
        const hasFields = Object.keys(requestedSchema?.properties ?? {}).length > 0
        return hasFields ? null : { tool, about, input: given({ url, ...more }) }
      }
      default:
        return null
    }
  }

  protected resultOf({ method, params }: Asked, { allow, always, answers = {} }: Answer) {
    switch (method) {
      case 'item/tool/requestUserInput': {
        const said = params.questions.filter(({ question }: Any) => answers[question])
        return { answers: Object.fromEntries(said.map((one: Any) => [one.id, { answers: [answers[one.question]] }])) }
      }
      case 'item/permissions/requestApproval':
        return { permissions: allow ? given(params.permissions) : {}, scope: always ? 'session' : 'turn' }
      case 'mcpServer/elicitation/request':
        return { action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null }
      default:
        return { decision: !allow ? 'decline' : always ? 'acceptForSession' : 'accept' }
    }
  }

  protected answerOf({ params }: Asked, { decision, action, permissions, scope, answers }: Any): Answer {
    if (answers) {
      const said = params.questions.filter(({ id }: Any) => answers[id])
      const all = Object.fromEntries(said.map(({ id, question }: Any) => [question, answers[id].answers.join(', ')]))
      return { allow: said.length > 0, answers: all }
    }
    const allow = /^accept/.test(decision ?? action ?? '') || Object.keys(permissions ?? {}).length > 0
    return { allow, always: decision === 'acceptForSession' || (allow && scope === 'session') }
  }
}
