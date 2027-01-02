// A chat with Codex, which speaks JSON-RPC in lines as `codex app-server`. The session stays one of Codex:
// it knows all that was said, keeps it in its own log, and can open it again in a terminal.
import fs from 'node:fs/promises'

import { cut, describe, textOf, withoutShell } from '../../extension/lib/items.js'
import type { Answer, Input, Item, Mode, Model } from '../shared/types.ts'
import { type Any, Chat } from './chat.ts'
import { programsWithFile, talk } from './computer.ts'

/** How every talk with Codex starts. */
export const HELLO = { method: 'initialize', params: { clientInfo: { name: 'agent-hub', version: '1' } } }
const TURNS = 20 // how many earlier messages are read, with all that Codex did for each
const SHOWN = 80
const AGAIN = 5000 // milliseconds between two looks at what another program does; each starts Codex for a moment
/** When Codex asks. Either way, its commands can only change files in the project without an approval. */
const ASKS: Partial<Record<Mode, string>> = { manual: 'untrusted', auto: 'on-request' }
const REQUEST = '## My request for Codex:' // VS Code puts what is open there before this line

type Asked = { id: number | string; method: string; params: Any }

/** Without what has no value. */
const given = (all: Input) => Object.fromEntries(Object.entries(all).filter(([, one]) => one != null))

/** What the owner sent: the words, and the pictures that the page can show. */
const sentTo = (content: Any[]) => {
  const words = content.map(({ text, path }) => text ?? (path ? `[${path}]` : '')).filter(Boolean)
  const pictures = content.flatMap(({ url }) => (/^data:image\//.test(url) ? [url] : []))
  return { text: words.join('\n').split(REQUEST).at(-1)!.trim(), ...(pictures.length > 0 && { pictures }) }
}

/** What the chat shows of a step of Codex, or null for what says nothing to the owner. */
export const itemOf = (step: Any, folder: string, isRunning = false): Item | null => {
  const { id, type, status, exitCode, error, success } = step
  const hasFailed = Boolean(exitCode || error || success === false || ['failed', 'declined'].includes(status))
  const use = (tool: string, input: Input, about: string = describe(tool, input), result = ''): Item => ({
    ...{ id, kind: 'tool', tool, about: about.replaceAll(`${folder}/`, ''), input },
    state: isRunning ? 'running' : hasFailed ? 'failed' : 'done',
    ...(result && { result: cut(result) }),
  })
  switch (type) {
    case 'userMessage':
      return { id, kind: 'you', ...sentTo(step.content) }
    case 'agentMessage':
    case 'plan':
      return step.text.trim() ? { id, kind: 'text', text: step.text } : null
    case 'commandExecution': {
      const { command, aggregatedOutput } = step
      return use('Bash', { command }, describe('Bash', { command: withoutShell(command) }), aggregatedOutput ?? '')
    }
    case 'fileChange':
      return use('Edit', { changes: step.changes }, step.changes.map(({ path }: Any) => path).join(', '))
    case 'mcpToolCall':
      return use(
        `${step.server}: ${step.tool}`,
        step.arguments ?? {},
        undefined,
        error?.message ?? textOf(step.result?.content),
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
      return use('Look at a picture', { path: step.path })
    case 'imageGeneration':
      return use('Make a picture', given({ path: step.savedPath, prompt: step.revisedPrompt }))
    case 'contextCompaction':
      return { id, kind: 'note', text: 'Codex shortened what it remembers of this session.' }
    default:
      return null
  }
}

/** What Codex is told when the owner has answered, and the other way round. */
const resultOf = ({ method, params }: Asked, { allow, always, answers = {} }: Answer) => {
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
const answerOf = ({ params }: Asked, { decision, action, permissions, scope, answers }: Any): Answer => {
  if (answers) {
    const said = params.questions.filter(({ id }: Any) => answers[id])
    const all = Object.fromEntries(said.map(({ id, question }: Any) => [question, answers[id].answers.join(', ')]))
    return { allow: said.length > 0, answers: all }
  }
  const allow = /^accept/.test(decision ?? action ?? '') || Object.keys(permissions ?? {}).length > 0
  return { allow, always: decision === 'acceptForSession' || (allow && scope === 'session') }
}

export class CodexChat extends Chat {
  protected readonly agent = 'Codex'
  #requests = 0
  #calls = new Map<string, string>() // what we asked the program, by the name of the request
  #asked = new Map<string, Asked>() // what the program asked the owner, by the item that shows it
  #others = new Set<Asked['id']>() // what it asked that Agent Hub does not know
  #running = new Set<string>() // the steps that are not done
  #changes = new Map<string, Any[]>() // what each step wants to change in files, also those of sub-agents
  #turn: string | null = null // the one at work
  #own = new Set<string>() // the turns of our own programs, which are shown from what those said
  #seen = new Set<string>() // the items of the other turns
  #used: string | null = null // the model of the last message
  #efforts = new Map<string, string>() // how long each model thinks, if nobody chose it
  #isLost = false // the program could not open the session
  #read = { changed: 0, at: 0 } // how new the log was when it was last read, and when that was

  get #thread() {
    return this.session.thread!
  }

  protected get model() {
    return this.session.model ?? this.#used
  }

  protected get hasBackground() {
    return this.#running.size > 0
  }

  async load() {
    try {
      const items = await this.#readLog()
      items.forEach((item: Item) => this.#seen.add(item.id))
      this.all.list.unshift(...items.slice(-SHOWN))
    } catch (error) {
      const text = `The earlier messages could not be read: ${(error as Error).message}`
      this.all.list.unshift({ id: 'unread', kind: 'note', isError: true, text })
    }
  }

  protected async readOn() {
    const changed = (await fs.stat(this.#thread.log).catch(() => null))?.mtimeMs ?? 0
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
    const { id: threadId, log } = this.#thread
    this.#read = { changed: (await fs.stat(log).catch(() => null))?.mtimeMs ?? 0, at: Date.now() }
    const asks: Record<string, [string, object]> = {
      ...(this.models.length === 0 && { models: ['model/list', {}] }),
      thread: ['thread/read', { threadId }],
      turns: ['thread/turns/list', { threadId, limit: TURNS, itemsView: 'full' }],
    }
    const found: Record<string, Any> = {}
    const command = [...(await this.options.command()), 'app-server']
    await talk(command, { id: 'hello', ...HELLO }, (line, say) => {
      const message = JSON.parse(line)
      if (message.id === 'hello') {
        say({ method: 'initialized' })
        Object.entries(asks).forEach(([id, [method, params]]) => say({ id, method, params }))
      } else if (message.id in asks) {
        found[message.id] = message
      }
      return Object.keys(found).length === Object.keys(asks).length || undefined
    })
    const { models, thread, turns } = found
    if (models?.result) {
      const all = models.result.data.filter(({ hidden }: Any) => !hidden)
      all.forEach((one: Any) => this.#efforts.set(one.model, one.defaultReasoningEffort))
      const named = (one: Any): Model => ({ value: one.model, name: one.displayName, about: one.description ?? '' })
      this.offer(all.map(named))
    }
    if (!turns.result) {
      throw new Error(turns.error.message)
    }
    if (!this.program) {
      this.#used = thread.result?.thread.model ?? this.#used
    }
    const isOpen = programsWithFile(log, this.folder).length > 0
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
    if (this.#isLost) {
      this.close() // the next program tries again
    }
    const input = [
      ...pictures.map(url => ({ type: 'image', url })),
      ...(text ? [{ type: 'text', text, text_elements: [] }] : []),
    ]
    return this.write(() => {
      const { mode, model } = this.session
      const other = model && model !== this.#used ? { model, effort: this.#efforts.get(model) } : {}
      const asks = { approvalPolicy: ASKS[mode] }
      this.session.model = null // Codex remembers it from now on
      return this.#call('turn/start', { threadId: this.#thread.id, input, ...asks, ...other })
    })
  }

  async answer(id: string, answer: Answer) {
    const asked = this.#asked.get(id)
    const item = this.all.get(id)
    if (!asked || !item?.isOpen) {
      return
    }
    this.tell({ id: asked.id, result: resultOf(asked, answer) })
    if (!answer.allow && answer.message && item.kind === 'ask') {
      await this.send(answer.message) // a refusal has no words of its own, but a message joins the work
    }
  }

  stop() {
    if (this.#turn) {
      this.tell(this.#call('turn/interrupt', { threadId: this.#thread.id, turnId: this.#turn }))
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
    const { folder: cwd, mode } = this.session
    this.start([...command, 'app-server'])
    this.tell(this.#call(HELLO.method, HELLO.params))
    this.tell({ method: 'initialized' })
    // The owner gets every question, whatever the settings of Codex say.
    const rights = { approvalPolicy: ASKS[mode], approvalsReviewer: 'user', sandbox: 'workspace-write' }
    this.tell(this.#call('thread/resume', { threadId: this.#thread.id, excludeTurns: true, cwd, ...rights }))
  }

  #call(method: string, params: object) {
    return { id: `hub-${this.#requests}`, method, params }
  }

  protected sent({ id, method, params, result }: Any) {
    if (method && id !== undefined) {
      this.#requests++
      this.#calls.set(id, method)
    }
    if (method === 'turn/start') {
      this.#used = params.model ?? this.#used
      this.said(sentTo(params.input))
    }
    if (method === 'turn/interrupt') {
      this.isStopping = true
    }
    if (!method) {
      this.#others.delete(id)
      const item = this.#itemFor(id)
      if (item && result) {
        const answer = answerOf(this.#asked.get(item)!, result)
        this.all.put({ ...this.all.get(item), isOpen: false, answer })
        this.emit('state')
      }
    }
  }

  #itemFor(request: Asked['id']) {
    return [...this.#asked].find(([, { id }]) => id === request)?.[0]
  }

  protected forget() {
    this.#requests = 0
    this.#turn = null
    this.#isLost = false
    this.#calls.clear()
    this.#asked.clear()
    this.#others.clear()
    this.#running.clear()
    this.#changes.clear()
  }

  protected line(message: Any) {
    const { id, method, params } = message
    if (!method) {
      return this.#reply(message)
    }
    if (id !== undefined) {
      return this.#question(message)
    }
    if (method === 'serverRequest/resolved') {
      return this.withdraw(this.#itemFor(params.requestId) ?? '')
    }
    if (method === 'item/started' && params.item.type === 'fileChange') {
      this.#changes.set(params.item.id, params.item.changes)
    }
    if (params?.threadId !== this.#thread.id) {
      return // what a sub-agent does is for the agent that started it
    }
    switch (method) {
      case 'turn/started':
        this.#turn = params.turn.id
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
      this.#running.add(item.id)
    } else {
      this.#running.delete(item.id)
    }
    this.all.put(item)
    if (!this.isWorking) {
      this.work(false) // a command that went on after the answer is done
    }
  }

  #completed({ status, error }: Any) {
    this.#turn = null
    if (status !== 'completed') {
      this.#running.clear()
      this.all.stop()
      const isFailed = status === 'failed'
      const text = isFailed ? (error?.message ?? 'Codex ended before it was done.') : 'Stopped.'
      this.all.add('note', { text, ...(isFailed && { isError: true }) })
    }
    this.isStopping = false
    this.work(false)
  }

  #reply({ id, result, error }: Any) {
    const method = this.#calls.get(id)
    this.#calls.delete(id)
    if (method === 'thread/resume') {
      this.#isLost = Boolean(error)
      if (error) {
        this.session.model ??= this.#used // it did not hear which one the owner chose
        this.#used = null
      }
      this.#used ??= result?.model ?? null
    }
    if (method === 'turn/interrupt' && error) {
      this.isStopping = false // it was done already
    } else if (error) {
      if (method !== 'turn/start' || !this.#isLost) {
        this.all.add('note', { isError: true, text: error.message })
      }
      this.work(this.#turn !== null)
    }
  }

  #question({ id, method, params }: Any) {
    const shown = this.#show(method, params)
    if (!shown) {
      this.#others.add(id)
      this.answerOthers()
      return
    }
    // Each program counts its questions from zero.
    const item = `ask-${params.itemId ?? params.turnId}-${id}`
    this.#asked.set(item, { id, method, params })
    const reason = params.reason ?? undefined
    this.all.put({ id: item, kind: 'ask', request: String(id), reason, always: [], isOpen: true, ...shown })
    this.emit('state')
  }

  /** What the owner sees of a question. They must see everything that they allow. */
  #show(method: string, params: Any) {
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const { command, cwd, kind, networkApprovalContext: network, additionalPermissions: access } = params
        const place = cwd === this.session.folder ? null : cwd
        const other = kind === 'command' ? null : kind
        const net = network ? `${network.protocol}://${network.host}` : 'Codex did not say which command.'
        const about = command ? withoutShell(command) : net
        return {
          ...{ tool: 'Bash', about: describe('Bash', { command: about }), always: [{ type: 'this command' }] },
          input: { command: command ?? '', ...given({ cwd: place, kind: other, network, access }) },
        }
      }
      case 'item/fileChange/requestApproval': {
        const changes = this.#changes.get(params.itemId)
        const unknown = changes ? null : 'Codex did not say which files it wants to change.'
        const input = given({ changes, 'May then change everything in': params.grantRoot, unknown })
        return { tool: 'Edit', about: '', input, always: [{ type: 'these files' }] } // the change names its files
      }
      case 'item/permissions/requestApproval':
        return { tool: 'more access', about: '', input: given(params.permissions), always: [{ type: 'this access' }] }
      case 'item/tool/requestUserInput': {
        const questions = params.questions.map(({ question, options }: Any) => ({ question, options: options ?? [] }))
        return { kind: 'question', tool: 'question', about: '', input: { questions } }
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

  protected answerOthers() {
    if (this.program?.isReplaying) {
      return
    }
    for (const id of [...this.#others]) {
      this.tell({ id, error: { code: -32601, message: 'Agent Hub does not know this request' } })
    }
  }
}
