// The agents and services on this computer: which are installed, signed in and up to date, and the buttons
// for that.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

import { readModels } from '../../extension/lib/chat.js'
import type { Tool } from '../shared/types.ts'
import { readAntigravityModels, readGrokModels } from './acp.ts'
import { ask, openTerminal, quoted, which } from './computer.ts'
import { NotReady, askService, commandOf } from './services.ts'
import { readCodex } from './usage.ts'

const LAST_WORDS = 1500
const LOOK = 1000

type Kind = {
  id: Tool['id']
  name: string
  command: string
  /** Null when the owner has to do it. */
  install: string | null
  signIn: string
  update: string | null
  newest: () => Promise<string>
  /** Whether the owner is signed in, or null when the command cannot say so. */
  isSignedIn: (file: string) => Promise<boolean | null>
  /** Fails when Agent Hub can no longer talk to it. */
  talks: (file: string) => Promise<unknown>
}

const get = async (address: string) => {
  const reply = await fetch(address, { signal: AbortSignal.timeout(15_000) })
  if (!reply.ok) {
    throw new Error(`${address} answered ${reply.status}.`)
  }
  return reply.text()
}
const fromNpm = async (name: string, tag: string) =>
  JSON.parse(await get(`https://registry.npmjs.org/-/package/${name}/dist-tags`))[tag]

/** Claude Code updates to the newest version, or to the stable one when the owner chose that. */
const claudeChannel = () => {
  try {
    const folder = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')
    return JSON.parse(fs.readFileSync(path.join(folder, 'settings.json'), 'utf8')).autoUpdatesChannel ?? 'latest'
  } catch {
    return 'latest'
  }
}

const works = (file: string, ...args: string[]) =>
  ask([file, ...args]).then(
    () => true,
    () => false,
  )

const isReady = (...asked: Parameters<typeof askService>) =>
  askService(...asked).then(
    () => true,
    error => (error instanceof NotReady ? false : null),
  )

const KINDS: Kind[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    signIn: 'claude auth login',
    update: 'claude update',
    newest: () => fromNpm('@anthropic-ai/claude-code', claudeChannel()),
    isSignedIn: async file => {
      const { stdout } = await ask([file, 'auth', 'status']).catch(error => error) // it fails when nobody is
      return JSON.parse(stdout).loggedIn
    },
    talks: file => readModels({ claude: file, folder: os.homedir(), limits: { memory: 2, cores: 2 } }),
  },
  {
    id: 'codex',
    name: 'Codex',
    command: 'codex',
    install: 'npm install -g @openai/codex',
    signIn: 'codex login',
    update: 'codex update',
    newest: () => fromNpm('@openai/codex', 'latest'),
    isSignedIn: file => works(file, 'login', 'status'),
    talks: readCodex,
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    command: 'agy',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    signIn: 'agy acp --login',
    update: 'agy update',
    newest: async () =>
      JSON.parse(await get('https://api.github.com/repos/google-antigravity/antigravity-cli/releases/latest')).tag_name,
    isSignedIn: file => works(file, 'usage', '--json'),
    talks: readAntigravityModels,
  },
  {
    id: 'grok',
    name: 'Grok',
    command: 'grok',
    install: 'curl -fsSL https://x.ai/cli/install.sh | bash',
    signIn: 'grok login',
    update: 'grok update',
    newest: async () => (await get('https://x.ai/cli/stable')).trim(),
    // It says so only in words for people. Whether it keeps a login is enough, and the login itself is not read.
    isSignedIn: async () =>
      Boolean(process.env.XAI_API_KEY) || fs.existsSync(path.join(os.homedir(), '.grok/auth.json')),
    talks: readGrokModels,
  },
  {
    id: 'github',
    name: 'GitHub',
    command: 'gh',
    // Linux installs and updates it with everything else.
    install: null,
    get signIn() {
      const file = commandOf('github')
      return `${!file || file === which('gh') ? 'gh' : quoted(file)} auth login`
    },
    update: null,
    newest: async () => '',
    isSignedIn: () => isReady('github', 'api', 'rate_limit'),
    talks: async () => {},
  },
  {
    id: 'notion',
    name: 'Notion',
    command: 'ntn',
    install: 'npm install -g ntn',
    signIn: 'NOTION_KEYRING=0 ntn login',
    update: 'npm install -g ntn@latest',
    newest: () => fromNpm('ntn', 'latest'),
    isSignedIn: () => isReady('notion', 'api', 'v1/users/me'),
    talks: file => ask([file, '--version']),
  },
]

/** Services are asked with the sign-in of the owner, so their command can be another one than that of the agents. */
const fileOf = ({ id, command }: Kind) => (id === 'github' || id === 'notion' ? commandOf(id) : which(command))

const isOlder = (version: string, newest: string) => version.localeCompare(newest, 'en', { numeric: true }) < 0

const versionIn = (text: string) => /\d+\.\d+\.\d+[\w.-]*/.exec(text)?.[0] ?? null

const nextFor = (kind: Kind, { version, newest, isSignedIn }: Tool): Tool['next'] => {
  if (!version) {
    return kind.install ? { does: 'install', command: kind.install } : null
  }
  if (isSignedIn === false) {
    return { does: 'sign in', command: kind.signIn }
  }
  return kind.update && newest && isOlder(version, newest) ? { does: 'update', command: kind.update } : null
}

export class Tools {
  list: Tool[] = KINDS.map(({ id, name }) => ({
    ...{ id, name, version: null, newest: null, isSignedIn: null, next: null },
    ...{ isBusy: true, said: null },
  }))
  #changed: () => void
  #ready: (id: Tool['id']) => void
  #pressed = new Set<string>()

  /** `ready` is called with an agent that was installed, updated or signed in. */
  constructor(changed: () => void, ready: (id: Tool['id']) => void = () => {}) {
    this.#changed = changed
    this.#ready = ready
  }

  /** Look at all of them again, or at one. */
  async check(id?: Tool['id']) {
    await Promise.all(KINDS.filter(kind => !id || kind.id === id).map(kind => this.#check(kind)))
  }

  #put(id: string, change: Partial<Tool>) {
    this.list = this.list.map(tool => (tool.id === id ? { ...tool, ...change } : tool))
    this.#changed()
  }

  async #check(kind: Kind, isLast = false) {
    const file = fileOf(kind)
    const [version, newest, isSignedIn] = await Promise.all([
      file
        ? ask([file, '--version']).then(
            ({ stdout }) => versionIn(stdout),
            () => null,
          )
        : null,
      kind.newest().then(versionIn, () => null),
      file ? kind.isSignedIn(file).catch(() => null) : null,
    ])
    if (this.#pressed.has(kind.id) && !isLast) {
      return // it is changing, and is looked at again afterwards
    }
    this.#pressed.delete(kind.id)
    const found = { ...this.list.find(({ id }) => id === kind.id)!, version, newest, isSignedIn, isBusy: false }
    this.#put(kind.id, { ...found, next: nextFor(kind, found) })
  }

  /** Say how the sign-in went, as soon as the terminal window is done with it. */
  async #follow(kind: Kind, script: string) {
    while (fs.existsSync(script)) {
      await wait(LOOK, undefined, { ref: false })
    }
    await this.#check(kind)
    const isSignedIn = this.list.find(({ id }) => id === kind.id)?.isSignedIn
    const text = isSignedIn ? 'You are signed in.' : 'The sign-in did not finish. Press Sign in to try again.'
    this.#put(kind.id, { said: typeof isSignedIn === 'boolean' ? { isError: !isSignedIn, text } : null })
    if (isSignedIn) {
      this.#ready(kind.id)
    }
  }

  /** Do what the button of an agent says. */
  async press(id: string) {
    const kind = KINDS.find(one => one.id === id)
    const { next, isBusy } = this.list.find(one => one.id === id) ?? {}
    if (!kind || !next || isBusy) {
      return
    }
    if (next.does === 'sign in') {
      const script = openTerminal(next.command)
      const text = 'Follow the steps in the terminal window. It shows here when you are signed in.'
      this.#put(id, { said: { isError: false, text } })
      this.#follow(kind, script)
      return
    }
    this.#pressed.add(id)
    this.#put(id, { isBusy: true, said: null })
    let said: Tool['said']
    try {
      await ask(['bash', '-c', `set -o pipefail; ${next.command}`], { seconds: 600 })
      const file = fileOf(kind)
      if (!file) {
        throw new Error(`It was installed, but the command ${kind.command} is not in the PATH of Agent Hub yet.`)
      }
      await kind.talks(file)
      said = { isError: false, text: next.does === 'install' ? 'Installed.' : 'Updated, and it still answers.' }
    } catch (error) {
      const { stderr, stdout, message } = error as Error & { stderr?: string; stdout?: string }
      said = { isError: true, text: (stderr?.trim() || stdout?.trim() || message).slice(-LAST_WORDS) }
    }
    this.#put(id, { said })
    await this.#check(kind, true)
    if (!said.isError) {
      this.#ready(kind.id)
    }
  }
}
