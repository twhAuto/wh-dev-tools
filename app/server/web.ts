// What the page asks of Agent Hub. Agents can change files and run commands, so nobody else may use this:
// it listens only on this computer, every request needs the key, and a request that comes from another
// web page is refused. The key is in no file and no address. A window gets it for a code that works once.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

import type { Agent, Answer, Event, Files, Item, Mode } from '../shared/types.ts'
import { MODES, MODE_NAMES } from '../shared/modes.ts'
import type { Chat } from './chat.ts'
import { openFile, openInCode, userOf } from './computer.ts'
import { readPlace } from './files.ts'
import type { SubAgent } from './helpers.ts'
import type { Hub } from './hub.ts'
import { readPicture } from './pictures.ts'
import { type Worker, workerFolders } from './workers.ts'

const CODE = 60 * 1000 // how long a code can be used
const FLUSH = 50 // milliseconds between updates of the page while an answer streams in
const LOOK = 1000
const ALIVE = 15 * 1000
const FULL = 64 * 1024 * 1024 // so much may wait for a window that does not read for a while
const SLOW = 30 * 1000 // a long chat with pictures can be larger, and then needs a moment
const LONG = 32 * 1024 * 1024 // as much as Claude takes in one message, with its pictures and files
const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/ // what Claude can read
const GONE = 'This worker is gone.'
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
}
const SAFE = {
  // A picture in a chat is inside its address, and is not loaded from anywhere.
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
}

class Refused extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Body = Record<string, unknown>

const text = (body: Body, name: string) => {
  const value = body[name]
  if (typeof value !== 'string' || !value) {
    throw new Refused(400, `${name} is missing.`)
  }
  return value
}

const readBody = async (request: http.IncomingMessage): Promise<Body> => {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of request) {
    size += part.length
    if (size <= LONG) {
      parts.push(part)
    }
  }
  if (size > LONG) {
    throw new Refused(413, 'This is too long.') // not before all of it was read, or the page would not hear it
  }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (body && typeof body === 'object') {
      return body
    }
  } catch {
    // Said below.
  }
  throw new Refused(400, 'This is not a message of the page.')
}

export class Web {
  #hub: Hub
  #pages: string
  #key = crypto.randomBytes(32).toString('hex')
  #codes = new Map<string, number>()
  #server = http.createServer((request, response) => {
    this.#answer(request, response).catch(error => this.#refuse(response, error))
  })

  constructor(hub: Hub, pages: string) {
    this.#hub = hub
    this.#pages = pages
  }

  get address() {
    const { port } = this.#server.address() as { port: number }
    return `http://127.0.0.1:${port}`
  }

  listen(port: number) {
    return new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject)
      this.#server.listen(port, '127.0.0.1', resolve)
    })
  }

  close() {
    this.#server.close()
    this.#server.closeAllConnections()
  }

  /** The address for one more window. */
  invite() {
    const code = crypto.randomBytes(32).toString('hex')
    this.#codes.set(code, Date.now() + CODE)
    return `${this.address}/#${code}`
  }

  #refuse(response: http.ServerResponse, error: Error) {
    const status = error instanceof Refused ? error.status : 500
    if (!response.headersSent) {
      response.writeHead(status, { ...SAFE, 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ error: error.message }))
    } else {
      response.destroy()
    }
  }

  async #answer(request: http.IncomingMessage, response: http.ServerResponse) {
    const { host, origin } = request.headers
    const own = new URL(this.address).port
    // Another name for this computer could belong to a web page that wants to get in.
    if (host !== `127.0.0.1:${own}` && host !== `localhost:${own}`) {
      throw new Refused(403, 'This address is not known here.')
    }
    if (origin && origin !== `http://${host}`) {
      throw new Refused(403, 'Another page may not use Agent Hub.')
    }
    const url = new URL(request.url ?? '/', `http://${host}`)
    if (!url.pathname.startsWith('/api/')) {
      return this.#page(url.pathname, response)
    }
    const name = url.pathname.slice('/api/'.length)
    if (name === 'enter' && request.method === 'POST') {
      // Others on this computer can see the address while the browser starts, because it is in its command.
      const user = userOf(request.socket)
      const isFromWindows = user === null && Boolean(process.env.WSL_DISTRO_NAME)
      if (user !== process.getuid?.() && user !== 0 && !isFromWindows) {
        throw new Refused(403, 'Agent Hub belongs to another user of this computer.')
      }
      return this.#send(response, { key: this.#enter(text(await readBody(request), 'code')) })
    }
    if (!this.#knows(request.headers.authorization)) {
      throw new Refused(401, 'The key is missing or old.')
    }
    if (name === 'events' && request.method === 'GET') {
      return this.#events(url.searchParams, response)
    }
    const action = request.method === 'POST' && Object.hasOwn(this.#actions, name) ? this.#actions[name] : null
    if (!action) {
      throw new Refused(404, 'There is no such thing.')
    }
    const body = await readBody(request)
    try {
      this.#send(response, (await action(body)) ?? {})
    } catch (error) {
      throw error instanceof Refused ? error : new Refused(409, (error as Error).message)
    }
  }

  #send(response: http.ServerResponse, value: object) {
    response.writeHead(200, { ...SAFE, 'Content-Type': 'application/json' })
    response.end(JSON.stringify(value))
  }

  #enter(code: string) {
    const until = this.#codes.get(code) ?? 0
    this.#codes.delete(code)
    if (until < Date.now()) {
      throw new Refused(401, 'This address was used already or is too old.')
    }
    return this.#key
  }

  #knows(header = '') {
    const [given, right] = [header, `Bearer ${this.#key}`].map(one => crypto.createHash('sha256').update(one).digest())
    return crypto.timingSafeEqual(given, right)
  }

  #page(name: string, response: http.ServerResponse) {
    const file = path.join(this.#pages, name === '/' ? 'index.html' : path.normalize(name))
    const type = TYPES[path.extname(file)]
    if (!type || !file.startsWith(`${this.#pages}${path.sep}`) || !fs.existsSync(file)) {
      throw new Refused(404, 'There is no such page.')
    }
    response.writeHead(200, { ...SAFE, 'Content-Type': type })
    response.end(fs.readFileSync(file))
  }

  #chat(body: Body) {
    return this.#hub.chat(text(body, 'session'))
  }

  #actions: Record<string, (body: Body) => Promise<object | undefined | null> | object | undefined> = {
    new: body => ({ session: this.#hub.newSession(text(body, 'project')) }),
    open: body => ({ session: this.#hub.openLog(text(body, 'log')) }),
    add: async body => {
      await this.#hub.addProject(text(body, 'folder'))
      return undefined
    },
    remove: body => {
      this.#hub.removeProject(text(body, 'project'))
      return undefined
    },
    move: body => {
      this.#hub.moveSession(text(body, 'session'), text(body, 'project'))
      return undefined
    },
    continue: async body => ({ session: await this.#hub.continueHere(text(body, 'session')) }),
    assistant: body => ({ session: this.#hub.openAssistant(body.isNew === true) }),
    send: body => {
      const pictures = (body.pictures ?? []) as string[]
      if (!Array.isArray(pictures) || !pictures.every(one => typeof one === 'string' && PICTURE.test(one))) {
        throw new Refused(400, 'This is not a picture that Claude can read.')
      }
      const files = (body.files ?? []) as { name: string; data: string }[]
      const isFile = (one: (typeof files)[number]) =>
        typeof one?.name === 'string' && typeof one.data === 'string' && BASE64.test(one.data)
      if (!Array.isArray(files) || !files.every(isFile)) {
        throw new Refused(400, 'This is not a file.')
      }
      const said = { trusts: body.trusts as string | undefined, goesOn: body.goesOn === true, pictures, files }
      const words = pictures.length + files.length > 0 && body.text === '' ? '' : text(body, 'text')
      return this.#hub.send(text(body, 'session'), words, said)
    },
    answer: async body => {
      const { allow, always, message, answers } = body.answer as Record<string, unknown>
      const answer: Answer = { allow: allow === true, always: always === true, message: String(message ?? '') }
      if (answers) {
        answer.answers = Object.fromEntries(Object.entries(answers).map(([name, one]) => [name, String(one)]))
      }
      await (await this.#chat(body)).answer(text(body, 'item'), answer)
      return undefined
    },
    stop: async body => {
      await (body.run
        ? (await this.#worker(text(body, 'run'), text(body, 'part'))).stop()
        : (await this.#chat(body)).stop())
      return undefined
    },
    mode: async body => {
      const mode = text(body, 'mode')
      if (!Object.hasOwn(MODE_NAMES, mode)) {
        throw new Refused(400, 'There is no such mode.')
      }
      ;(await this.#chat(body)).setMode(mode as Mode)
      return undefined
    },
    model: async body => {
      const agent = text(body, 'agent')
      if (!Object.hasOwn(MODES, agent)) {
        throw new Refused(400, 'There is no such agent.')
      }
      const model = body.model ? text(body, 'model') : null
      return { session: await this.#hub.choose(text(body, 'session'), agent as Agent, model) }
    },
    file: async body => {
      body.project ? openInCode(await this.#place(body)) : openFile(...(await this.#named(body)))
      return undefined
    },
    read: async body => readPlace(await this.#place(body), body.version),
    picture: async body => readPicture(...(await this.#named(body))),
    tool: async body => {
      await this.#hub.pressTool(text(body, 'tool'))
      return undefined
    },
    pulls: body => this.#hub.pulls(text(body, 'project')),
    tickets: body => this.#hub.tickets(text(body, 'project')),
    backlogs: () => this.#hub.backlogs(),
    backlog: body => {
      this.#hub.setBacklog(text(body, 'project'), body.backlog ? text(body, 'backlog') : null)
      return undefined
    },
    look: async () => {
      await Promise.all([this.#hub.readProjects(true), this.#hub.checkTools(), this.#hub.readUsage()])
      return undefined
    },
  }

  /** Where the file or folder is that the page of a project names. The project itself has no name. */
  #place(body: Body) {
    return this.#hub.placeOf(text(body, 'project'), body.name === '' ? '' : text(body, 'name'))
  }

  /** The file that a chat or worker names, and the folders in which a short name is. */
  async #named(body: Body): Promise<[href: string, folders: string[]]> {
    const href = text(body, 'href')
    if (!body.run) {
      const chat = await this.#chat(body)
      return [href, [chat.session.folder, path.join(chat.home, 'files')]]
    }
    const folders = await workerFolders(text(body, 'run'), text(body, 'part'))
    if (!folders) {
      throw new Error(GONE)
    }
    // The files of a worker can have moved since it named them.
    return [href.replace(/^file:\/\//, '').replace(`${folders[0]}/`, ''), folders]
  }

  async #worker(run: string, part: string) {
    const worker = await this.#hub.worker(run, part)
    if (!worker) {
      throw new Error(GONE)
    }
    return worker
  }

  /** Everything that one window shows: the list, and the chat, worker or sub-agent in the middle. */
  async #events(shown: URLSearchParams, response: http.ServerResponse) {
    const hub = this.#hub
    const [session, helper, run, part] = ['session', 'helper', 'run', 'part'].map(name => shown.get(name))
    const chat = session && !helper ? await hub.chat(session).catch(() => null) : null
    const worker =
      session && helper
        ? await hub.subAgent(session, helper).catch(() => null)
        : run && part
          ? await hub.worker(run, part)
          : null
    await chat?.follow().catch(() => {}) // it can have gone on in another program
    if (response.destroyed) {
      return // the window shows something else already
    }
    const stops: (() => void)[] = []
    response.on('close', () => stops.forEach(stop => stop()))
    response.writeHead(200, { ...SAFE, 'Content-Type': 'application/x-ndjson' })
    let lastRead = Date.now()
    const say = (event: Event) => {
      if (!response.writableNeedDrain) {
        lastRead = Date.now()
      }
      response.write(`${JSON.stringify(event)}\n`)
      if (response.writableLength > FULL && Date.now() - lastRead > SLOW) {
        response.destroy()
      }
    }
    const tellHub = () => say({ type: 'hub', hub: hub.state() })
    tellHub()
    hub.on('changed', tellHub)
    hub.windows++
    stops.push(() => {
      hub.off('changed', tellHub)
      hub.windows--
    })
    stops.push(this.#repeat(ALIVE, () => say({ type: 'alive' })))
    hub.readProjects()
    if (chat && session) {
      hub.seen(session, 1)
      stops.push(() => hub.seen(session, -1))
      const replaced = (old: string, instead: string) => old === session && say({ type: 'gone', instead })
      hub.on('replaced', replaced)
      stops.push(() => hub.off('replaced', replaced))
      stops.push(
        // Codex knows nothing of that folder in a session that was started elsewhere.
        this.#show(chat, say, chat.session.from === 'codex' ? undefined : () => hub.files(session)),
        this.#repeat(LOOK, () => chat.follow().catch(() => {})),
      )
    } else if (worker) {
      stops.push(
        this.#show(worker, say),
        this.#repeat(LOOK, () => worker.follow().catch(() => {})),
      )
    } else if (session || run) {
      say({ type: 'gone' })
    }
  }

  #repeat(time: number, action: () => void) {
    const timer = setInterval(action, time)
    return () => clearInterval(timer)
  }

  /** Tell a window about what is in the middle: first all of it, and then what changes. */
  #show(one: Chat | Worker | SubAgent, say: (event: Event) => void, readFiles?: () => Files) {
    const changed = new Map<string, Item>()
    let timer: NodeJS.Timeout | undefined
    let files: Files | null = null
    const look = () => {
      try {
        return readFiles?.() ?? null
      } catch {
        return files // the agent is changing them; the next look comes soon
      }
    }
    files = look()
    say({ type: 'all', items: one.items, state: one.state(), files })
    const flush = () => {
      clearTimeout(timer)
      timer = undefined
      if (changed.size > 0) {
        say({ type: 'items', items: [...changed.values()] })
        changed.clear()
      }
    }
    const put = (item: Item) => {
      changed.set(item.id, item)
      timer ??= setTimeout(flush, FLUSH)
    }
    const tell = () => {
      flush() // the items that led to the state come first
      say({ type: 'state', state: one.state() })
    }
    const stop = this.#repeat(LOOK, () => {
      const next = look()
      if (next && JSON.stringify(next) !== JSON.stringify(files)) {
        files = next
        say({ type: 'files', files })
      }
    })
    const source = one as Chat
    source.on('item', put)
    source.on('state', tell)
    return () => {
      stop()
      clearTimeout(timer)
      source.off('item', put)
      source.off('state', tell)
    }
  }
}
