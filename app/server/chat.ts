// One chat with an agent. Its program starts with the first message, and ends when nothing happened for a
// while. What the program says and understands is in `claude.ts`, `codex.ts` and `acp.ts`.
//
// Everything a chat shows follows from the lines of the program and from what was sent to it. After a
// restart of Agent Hub, both are read again, so `line` and `sent` must not do anything else.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'

import { environment } from '../../extension/lib/chat.js'
import { Items } from '../../extension/lib/items.js'
import { apart } from '../shared/attached.ts'
import type { Agent, Answer, ChatState, From, Item, Mode, Model } from '../shared/types.ts'
import { keepPicture } from './pictures.ts'
import { type Limits, type Message, Program } from './program.ts'

const REST = 20 * 60 * 1000 // without work for this long, the program ends; the next message resumes it
const TITLE = 60
const HEARD = 'heard.json' // beside the program

/** What is kept of a session, in `session.json` in its folder. */
export type Session = {
  id: string
  /** Who answers in it. */
  agent: Agent
  /** The name that Claude Code gave the session, once it has one. */
  claude: string | null
  /** The same for the other agents, and the log if it is known. */
  thread: { id: string; log: string | null } | null
  name: string | null
  folder: string
  /** The repository in which it was started, also from a worktree, or else the folder. */
  project: string
  mode: Mode
  model: string | null
  /** Where it was started, or null for Agent Hub. */
  from: From | null
  /** The earlier session that this one goes on with, and the file that says what happened in it. */
  before: { agent: Agent; id: string; name: string | null; folder: string; log: string | null } | null
  isAssistant: boolean
  last: number
}

/** The earlier session that this one starts as a copy of. Without one, the agent reads what was said there. */
export const copied = ({ agent, before }: Session) =>
  before?.agent === agent && ['claude', 'codex'].includes(agent) ? before : null

/** Stands for what was said before when the agent cannot tell it. */
export const unread = (why: string): Item => ({
  ...{ id: 'unread', kind: 'note', isError: true },
  text: `The earlier messages could not be read: ${why}`,
})

export type Options = {
  session: Session
  /** The folder of the session. */
  home: string
  /** What the agent is told beside its own rules. */
  rules: () => string
  /** The command that starts the agent. */
  command: () => Promise<string[]>
  limits: Limits | null
  /** The folders beside its own in which the agent may work. */
  folders: () => string[]
  rest?: number
  patience?: number
}

// biome-ignore lint/suspicious/noExplicitAny: the messages of the agents have no types of their own
export type Any = any

/** Events: `item` with each new or changed item, and `state` when anything that `state()` returns changed. */
export abstract class Chat extends EventEmitter<{ item: [Item]; state: [] }> {
  readonly session: Session
  readonly home: string
  models: Model[] = []
  protected abstract readonly agent: string
  protected readonly options: Options
  protected readonly all: Any = new (Items as Any)((item: Item) => this.emit('item', item), null, keepPicture)
  protected program: Program | null = null
  protected isWorking = false
  protected isStopping = false
  protected lastWork = 0 // when our own program was last at work
  #starting: Promise<void> = Promise.resolve()
  #closing: Promise<void> | null = null
  #rest: NodeJS.Timeout | undefined
  #isUntouched: boolean
  #isOpening = false // the program runs, and does not take messages yet
  #hasMessage = false // the program got one
  #following: Promise<void> | null = null

  constructor(options: Options) {
    super()
    this.options = options
    this.session = options.session
    this.home = options.home
    this.#isUntouched = !fs.existsSync(options.home) // the folder comes with the first message
  }

  /** Show what was said before, up to the start of the program when one runs. */
  abstract load(started?: number): Promise<void>
  /** Send a message. The pictures are addresses that hold the whole picture. */
  abstract send(text: string, pictures?: string[]): Promise<void>
  /** Answer a question, unless it was answered already or the program no longer waits for it. */
  abstract answer(id: string, answer: Answer): Promise<void>
  abstract stop(): void
  /** The mode that the owner chose. It holds until they choose another, also in the next program. */
  abstract setMode(mode: Mode): void
  abstract setModel(model: string | null): void

  /** Start the program, and tell it what it has to know before the first message. */
  protected abstract open(): Promise<void>
  /** What the program said. */
  protected abstract line(message: Any): void
  /** What was sent to the program, now or before a restart. */
  protected abstract sent(message: Any): void
  /** Answer what the program asked and Agent Hub does not know, but not while the log is read again. */
  protected abstract answerOthers(): void
  /** Forget what belonged to the program, which has ended, and tell this to those who wait for it. */
  protected abstract forget(why: string): void
  /** Show what another program did in the session, and say whether there was something. */
  protected abstract readOn(): Promise<boolean>
  /** Whether a command goes on after the answer. */
  protected abstract get hasBackground(): boolean

  get items(): Item[] {
    return this.all.list
  }

  /** Whether the agent said that one of its sub-agents is done or stopped. */
  isOver(_task: string) {
    return false
  }

  get isRunning() {
    return this.program !== null
  }

  protected get mode() {
    return this.session.mode
  }

  protected get model() {
    return this.session.model
  }

  state(): ChatState {
    const { agent, from, before, name, folder } = this.session
    const isWaiting = this.items.some(item => 'isOpen' in item && item.isOpen)
    const isBusy = this.isWorking ? 'working' : this.hasBackground ? 'background' : 'idle'
    const is = isWaiting ? 'waiting' : isBusy
    return {
      ...{ kind: 'chat', agent, is, name, folder, mode: this.mode, model: this.model, models: this.models },
      ...{ from, goesOn: before?.agent ?? null, isCopy: copied(this.session) !== null },
      isUntouched: this.#isUntouched,
    }
  }

  /** Show which models there are. What the chat's own program says comes first. */
  offer(models: Model[]) {
    if (this.models.length === 0) {
      this.models = models
      this.emit('state')
    }
  }

  /** Show what another program did in the session, such as VS Code. What our own did is shown already. */
  follow() {
    this.#following ??= this.readOn()
      .then(hasMore => {
        if (hasMore && this.isDone) {
          this.close() // our own program does not know of it, and the next one reads the session again
        }
      })
      .finally(() => {
        this.#following = null
      })
    return this.#following
  }

  /** Go on with the program that an earlier Agent Hub left, and say whether there was one. */
  resume() {
    const program = Program.find(this.folder)
    if (program) {
      this.#follow(program)
      if (!this.#hasMessage) {
        this.close() // that Agent Hub ended while it opened the session, and the owner still has the message
      }
    }
    return program !== null
  }

  /** End the program. The chat itself can go on later. */
  close() {
    clearTimeout(this.#rest)
    const ending = this.program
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
    const isIdle = this.isDone
    if (isIdle) {
      this.close()
    }
    this.program?.leave()
    if (isIdle) {
      fs.rmSync(this.folder, { recursive: true, force: true })
    }
  }

  /** Nothing is lost when the program ends now. */
  protected get isDone() {
    return this.state().is === 'idle' && !this.program?.isSending
  }

  protected get folder() {
    return path.join(this.home, 'program')
  }

  protected start(command: string[]) {
    const { id: name, folder: cwd } = this.session
    const { limits } = this.options
    if (fs.existsSync(cwd) && fs.realpathSync(cwd) !== cwd) {
      throw new Error(`${cwd} leads to another folder now. Send the message again.`) // and the owner is asked about it
    }
    const env = { ...environment(), AGENT_HUB_SESSION: name } // the task runner writes it down
    const program = Program.start({ folder: this.folder, name, command, cwd, env, limits })
    fs.writeFileSync(path.join(this.folder, HEARD), this.#toHear(), { mode: 0o600 })
    this.#follow(program)
  }

  #follow(program: Program) {
    this.program = program
    this.#hasMessage = false
    this.#isUntouched = false
    program.on('line', line => this.#line(line))
    program.on('sent', message => this.sent(message))
    program.on('ended', why => this.#ended(why))
    program.follow()
    this.answerOthers()
    this.work(this.isWorking) // the times count from now on
  }

  /** Send a message, and start the program for it if none runs. */
  protected write(message: () => Message) {
    const sent = this.#starting.then(async () => {
      if (this.program && this.isDone && this.#heard() !== this.#toHear()) {
        this.close() // the next one hears what has changed
      }
      await this.#closing // a message to a program that is ending would be lost
      if (!this.program) {
        await this.#open()
      }
      this.tell(message())
    })
    this.#starting = sent.catch(() => {})
    return sent
  }

  /** What the next program starts with: its own folder, the rules, and the other folders. */
  #toHear() {
    return JSON.stringify([this.session.folder, this.options.rules(), this.options.folders()])
  }

  /** What the program was started with, maybe by an earlier Agent Hub. */
  #heard() {
    const file = path.join(this.folder, HEARD)
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  }

  async #open() {
    this.#isOpening = true
    this.work(true)
    try {
      await this.open()
    } catch (error) {
      this.close()
      this.work(false)
      throw error
    } finally {
      this.#isOpening = false
    }
  }

  protected tell(message: Message) {
    this.program?.send(message)
    this.sent(message)
  }

  /** The owner sent a message, now or before a restart. Its first words name a session without a name. */
  protected said(message: { text: string; pictures?: string[] }) {
    this.#hasMessage = true
    const { text, files } = apart(message.text)
    const [first] = text.trim().split('\n')
    this.session.name ??= first.slice(0, TITLE) || (files[0] ? path.basename(files[0]) : 'Picture')
    this.all.add('you', message)
    this.work(true)
  }

  protected work(isWorking: boolean) {
    if (this.isWorking && !isWorking) {
      this.lastWork = Date.now()
    }
    this.isWorking = isWorking
    clearTimeout(this.#rest)
    if (!isWorking && this.program) {
      this.#rest = setTimeout(() => this.isDone && this.close(), this.options.rest ?? REST).unref()
    }
    this.emit('state')
  }

  /** The program no longer needs an answer, for example because it was stopped. */
  protected withdraw(id: string) {
    const item = this.all.get(id)
    if (item?.isOpen) {
      this.all.put({ ...item, isOpen: false })
      this.emit('state')
    }
  }

  #ended(why: string) {
    const words = this.program?.words()
    const text = this.isStopping
      ? 'Stopped.'
      : `${this.agent} ended before it was done (${why}).${words ? `\n${words}` : ''}`
    this.program = null
    this.forget(text)
    this.all.stop()
    if (this.isWorking && !this.#isOpening) {
      this.all.add('note', { text, ...(!this.isStopping && { isError: true }) })
    }
    this.isStopping = false
    fs.rmSync(this.folder, { recursive: true, force: true }) // the agent has the whole session in its log
    this.work(false)
  }

  #line(line: string) {
    let message: Any
    try {
      message = JSON.parse(line)
    } catch {
      return // not for us, such as a warning of another program
    }
    this.line(message)
  }
}
