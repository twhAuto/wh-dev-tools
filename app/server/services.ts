// The commands of the services beside the agents: GitHub and Notion. Each keeps its own sign-in.
import fs from 'node:fs'

import type { Service } from '../shared/types.ts'
import { ask, which } from './computer.ts'

/** Without a keychain on the computer, Notion keeps the sign-in in a file that only the owner can read. */
const SERVICES: Record<Service, { name: string; command: string; before: string[] }> = {
  github: { name: 'GitHub', command: 'gh', before: [] },
  notion: { name: 'Notion', command: 'ntn', before: ['env', 'NOTION_KEYRING=0'] },
}

/** A service cannot be asked before its command is installed and the owner has signed in. */
export class NotReady extends Error {
  readonly service: Service

  constructor(service: Service) {
    super(`${SERVICES[service].name} is not set up.`)
    this.service = service
  }
}

const AT_ONCE = 4 // commands, so that a project with many repositories does not keep the computer busy
let atWork = 0
const waiting: (() => void)[] = []

/** Do something as soon as few enough others are at work. */
export const inTurn = async <T>(action: () => Promise<T>) => {
  if (atWork === AT_ONCE) {
    await new Promise<void>(resolve => waiting.push(resolve)) // the one before leaves its place to this one
  } else {
    atWork++
  }
  try {
    return await action()
  } finally {
    const next = waiting.shift()
    next ? next() : atWork--
  }
}

/** What a list holds, or why it cannot be read. So one that fails does not hide the others beside it. */
export const readList = async <T>(reading: Promise<{ open: T[]; isAll: boolean }>) => {
  try {
    return { ...(await reading), problem: null }
  } catch (error) {
    if (error instanceof NotReady) {
      throw error // which counts for all of them
    }
    return { open: [], isAll: true, problem: (error as Error).message }
  }
}

/** Whether a command is a script that hands its arguments on to another program. */
const isWrapper = (file: string) => {
  const start = Buffer.alloc(4096)
  try {
    const opened = fs.openSync(file, 'r')
    fs.readSync(opened, start)
    fs.closeSync(opened)
  } catch {
    return false // it can be run, but not read
  }
  return start.toString('latin1', 0, 2) === '#!' && start.includes('"$@"')
}

/**
 * Where the command of a service is, or null. A script around it can sign agents in as somebody else, such as
 * a bot that sees less. The app shows the owner what they can see themselves, so it takes the command behind it.
 */
export const commandOf = (service: Service) => {
  const { command } = SERVICES[service]
  return which(command, file => !isWrapper(file)) ?? which(command)
}

/** Ask a service with its command, and return what that said. */
export const askService = async (service: Service, ...args: string[]) => {
  const { name, before } = SERVICES[service]
  const file = commandOf(service)
  if (!file) {
    throw new NotReady(service)
  }
  try {
    return (await inTurn(() => ask([...before, file, ...args]))).stdout
  } catch (error) {
    const { code, stderr } = error as { code?: unknown; stderr?: string }
    // Both commands end with 4 when nobody is signed in. With a sign-in that is too old, GitHub's says this.
    if (code === 4 || /HTTP 401/.test(stderr ?? '')) {
      throw new NotReady(service)
    }
    throw new Error(stderr?.trim() || `${name} gave no answer.`)
  }
}
