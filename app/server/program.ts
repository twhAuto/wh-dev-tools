// The program of an agent. It goes on when Agent Hub ends: it reads from a named pipe and writes to a log
// in the folder of its session. What Agent Hub sends is written down beside the log, with the place in
// the log, so that the next Agent Hub can read both again in the same order and continue.
import { type ChildProcess, execFile, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'

import { ours } from '../../extension/lib/chat.js'

export const SLICE = 'agenthubapp.slice' // all agents together share its limits
const LOOK = 1000 // milliseconds between two looks whether the program still runs
const AGAIN = 20 // milliseconds until the next try when the pipe to the program is full
const PATIENCE = 3000 // how long an Agent Hub that ends waits for a program to take a message
const LAST_WORDS = 2000

export type Limits = { memory: number; cores: number }
export type Message = Record<string, unknown>
type Sent = { at: number; message: Message }
type Process = { pid: number; start: string; unit: string | null }
type Start = {
  folder: string
  name: string
  command: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  /** Without limits, the program is not put in a scope of its own. Only tests do that. */
  limits: Limits | null
}

/** When a process started, as Linux counts it, or null when it has ended. Its number can be used again. */
const startOf = (pid: number) => {
  try {
    const [state, ...rest] = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')
    return state === 'Z' ? null : rest[18]
  } catch {
    return null
  }
}

export class Program extends EventEmitter<{ line: [string]; sent: [Message]; ended: [string] }> {
  readonly folder: string
  /** True while it reads what an earlier Agent Hub has seen or missed. Nothing may be sent then. */
  isReplaying = false
  #process: Process
  #child: ChildProcess | null
  #input: number
  #unsent: Buffer = Buffer.alloc(0) // what the program has not taken yet
  #sending: NodeJS.Timeout | undefined
  #log: number
  #offset = 0 // the part of the log that was read, up to the end of a line
  #rest: Buffer = Buffer.alloc(0) // the start of a line that is not complete
  #past: Sent[] = []
  #watcher: fs.FSWatcher | null = null
  #timer: NodeJS.Timeout | null = null
  #hasEnded = false

  private constructor(folder: string, process: Process, child: ChildProcess | null) {
    super()
    this.folder = folder
    this.#process = process
    this.#child = child
    ours.add(process.pid)
    // Open for both, so that it opens also when the program does not read yet or has ended.
    this.#input = fs.openSync(path.join(folder, 'in'), fs.constants.O_RDWR | fs.constants.O_NONBLOCK)
    this.#log = fs.openSync(path.join(folder, 'log'), 'r')
  }

  static start({ folder, name, command, cwd, env, limits }: Start) {
    fs.rmSync(folder, { recursive: true, force: true })
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    execFileSync('mkfifo', ['-m', '600', path.join(folder, 'in')])
    for (const file of ['log', 'errors', 'sent']) {
      fs.writeFileSync(path.join(folder, file), '', { mode: 0o600 })
    }
    // A name of its own each time, because what the last program started can need a while to end.
    const unit = limits ? `agent-hub-${name}-${randomUUID().slice(0, 8)}.scope` : null
    const scope = limits
      ? [
          ...['systemd-run', '--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, `--slice=${SLICE}`],
          ...[`--property=MemoryMax=${limits.memory}G`, '--property=MemorySwapMax=0'],
          ...[`--property=CPUQuota=${limits.cores * 100}%`, '--'],
        ]
      : []
    // The program holds the pipe open itself. Otherwise it would end together with Agent Hub.
    const open = `exec "$@" 0<>"$AGENT_HUB_PROGRAM/in" >>"$AGENT_HUB_PROGRAM/log" 2>>"$AGENT_HUB_PROGRAM/errors"`
    const [file, ...args] = ['sh', '-c', open, 'sh', ...scope, ...command]
    const child = spawn(file, args, {
      cwd,
      env: { ...env, AGENT_HUB_PROGRAM: folder },
      detached: true,
      stdio: 'ignore',
    })
    child.on('error', () => {}) // it has no number then
    child.unref()
    if (!child.pid) {
      throw new Error(`The program could not start in ${cwd}.`)
    }
    const process = { pid: child.pid, start: startOf(child.pid) ?? '', unit }
    fs.writeFileSync(path.join(folder, 'process.json'), JSON.stringify(process), { mode: 0o600 })
    return new Program(folder, process, child)
  }

  /** The program that an earlier Agent Hub left in this folder, also when it has ended since. */
  static find(folder: string) {
    let process: Process
    try {
      process = JSON.parse(fs.readFileSync(path.join(folder, 'process.json'), 'utf8'))
    } catch {
      return null
    }
    const program = new Program(folder, process, null)
    const sent = fs.readFileSync(path.join(folder, 'sent'), 'utf8').split('\n')
    program.#past = sent.slice(0, -1).map(line => JSON.parse(line)) // the last line is empty or was cut off
    const unsent = path.join(folder, 'unsent')
    if (fs.existsSync(unsent)) {
      program.#unsent = fs.readFileSync(unsent)
      fs.rmSync(unsent)
    }
    return program
  }

  /** Start to read. First comes what is there already, before this returns. */
  follow() {
    this.isReplaying = true
    this.#read()
    for (const { message } of this.#past.splice(0)) {
      this.emit('sent', message)
    }
    this.isReplaying = false
    this.#watcher = fs.watch(path.join(this.folder, 'log'), () => this.#read())
    this.#watcher.on('error', () => {}) // the look every second is enough
    this.#timer = setInterval(() => this.#look(), LOOK)
    this.#child?.on('exit', (code, signal) => this.#end(String(signal ?? code)))
    this.#push()
  }

  send(message: Message) {
    fs.appendFileSync(path.join(this.folder, 'sent'), `${JSON.stringify({ at: this.#offset, message })}\n`)
    this.#unsent = Buffer.concat([this.#unsent, Buffer.from(`${JSON.stringify(message)}\n`)])
    this.#push()
  }

  /** Write as much as the pipe takes. A long message needs several times. */
  #push() {
    clearTimeout(this.#sending)
    if (!this.#write()) {
      this.#sending = setTimeout(() => this.#push(), AGAIN)
    }
  }

  /** Write until all is sent or the pipe is full, and say whether all is sent. */
  #write() {
    try {
      while (this.#unsent.length > 0) {
        this.#unsent = this.#unsent.subarray(fs.writeSync(this.#input, this.#unsent))
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') {
        throw error
      }
    }
    return !this.isSending
  }

  /** Whether the program has opened the pipe. What is in it is lost when nobody has it open. */
  #hasPipe() {
    try {
      return fs.readlinkSync(`/proc/${this.#process.pid}/fd/0`) === fs.realpathSync(path.join(this.folder, 'in'))
    } catch {
      return false
    }
  }

  /** True while the program has not taken all that was sent. */
  get isSending() {
    return this.#unsent.length > 0
  }

  /** The end of what it wrote to its error output. */
  words() {
    return fs.readFileSync(path.join(this.folder, 'errors'), 'utf8').slice(-LAST_WORDS).trim()
  }

  /** End the program and everything that it started. `ended` comes when it is gone. */
  stop() {
    const { pid, start, unit } = this.#process
    if (unit) {
      execFile('systemctl', ['--user', 'stop', unit], () => this.#look())
    } else if (startOf(pid) === start) {
      process.kill(-pid)
    }
  }

  /** Stop reading. The program goes on. */
  leave() {
    if (this.#hasEnded) {
      return
    }
    clearInterval(this.#timer ?? undefined)
    clearTimeout(this.#sending)
    this.#watcher?.close()
    const end = Date.now() + PATIENCE
    const isTaken = () => this.#write() && this.#hasPipe()
    while (startOf(this.#process.pid) === this.#process.start && !isTaken() && Date.now() < end) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, AGAIN) // nothing else may happen in between
    }
    if (this.isSending) {
      fs.writeFileSync(path.join(this.folder, 'unsent'), this.#unsent, { mode: 0o600 }) // for the next Agent Hub
    }
    fs.closeSync(this.#input)
    this.#hasEnded = true
    fs.closeSync(this.#log)
  }

  #look() {
    if (!this.#hasEnded) {
      this.#read()
      if (startOf(this.#process.pid) !== this.#process.start) {
        this.#end('unknown')
      }
    }
  }

  #end(why: string) {
    if (!this.#hasEnded) {
      this.#read()
      ours.delete(this.#process.pid)
      this.leave()
      this.emit('ended', why)
    }
  }

  #read() {
    const buffer = Buffer.alloc(1024 * 1024)
    while (!this.#hasEnded) {
      const size = fs.readSync(this.#log, buffer, 0, buffer.length, this.#offset + this.#rest.length)
      if (size === 0) {
        return
      }
      const text = Buffer.concat([this.#rest, buffer.subarray(0, size)])
      let start = 0
      for (let end = text.indexOf(10); end >= 0 && !this.#hasEnded; end = text.indexOf(10, start)) {
        while (this.#past.length > 0 && this.#past[0].at <= this.#offset) {
          this.emit('sent', this.#past.shift()!.message)
        }
        const line = text.toString('utf8', start, end)
        this.#offset += end + 1 - start // before the line is read, because the answer to it comes after it
        start = end + 1
        this.#rest = text.subarray(start)
        this.emit('line', line)
      }
      this.#rest = text.subarray(start)
    }
  }
}
