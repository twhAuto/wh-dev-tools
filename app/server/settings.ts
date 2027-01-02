// What the owner set, and what Agent Hub has to remember: ~/agent-hub/app.json.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Backlog, Mode } from '../shared/types.ts'

const DEFAULTS = {
  port: 47115,
  /** What one session and the commands it runs may use: memory in GB, and processor cores. */
  memory: 4,
  cores: 4,
  /** What all sessions together may use. */
  allMemory: 12,
  allCores: 16,
  /** When a new session asks for approval. */
  mode: 'auto' as Mode,
  /** Where the assistant starts. Empty: the folder around this clone. */
  assistantFolder: '',
  /** The Claude Code program. Empty: the newest one on this computer. */
  claude: '',
  /** The browser that shows the window; it has to know --app. Empty: Edge, or Chrome. */
  browser: '',
  /** Folders whose Claude Code settings the owner trusts. */
  trusted: [] as string[],
  /** The folders that the owner added as projects. */
  roots: [] as string[],
  /** The project to which the owner moved a session, by the name that the session keeps. */
  moved: {} as Record<string, string>,
  /** Where the tickets of each project are, by its folder. */
  backlogs: {} as Record<string, Backlog>,
  /** The session that is the assistant's. */
  assistant: null as string | null,
}
export type Settings = typeof DEFAULTS

export const root = () => path.join(os.homedir(), 'agent-hub')

/** Write a file so that nobody ever reads half of it. */
export const writeWhole = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(`${file}.new`, text, { mode: 0o600 })
  fs.renameSync(`${file}.new`, file)
}

export const writeJson = (file: string, value: unknown) => writeWhole(file, `${JSON.stringify(value, null, 2)}\n`)

const file = () => path.join(root(), 'app.json')

const read = (): Partial<Settings> => (fs.existsSync(file()) ? JSON.parse(fs.readFileSync(file(), 'utf8')) : {})

export const readSettings = (): Settings => ({ ...DEFAULTS, ...read() })

/** Keep a change. What the owner wrote in the file stays. */
export const keep = (change: Partial<Settings>) => writeJson(file(), { ...read(), ...change })
