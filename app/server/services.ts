// The commands of the services beside the agents: GitHub and Notion. Each keeps its own sign-in.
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

/** Ask a service with its command, and return what that said. */
export const askService = async (service: Service, ...args: string[]) => {
  const { name, command, before } = SERVICES[service]
  const file = which(command)
  if (!file) {
    throw new NotReady(service)
  }
  try {
    return (await ask([...before, file, ...args])).stdout
  } catch (error) {
    const { code, stderr } = error as { code?: unknown; stderr?: string }
    // Both commands end with 4 when nobody is signed in. With a sign-in that is too old, GitHub's says this.
    if (code === 4 || /HTTP 401/.test(stderr ?? '')) {
      throw new NotReady(service)
    }
    throw new Error(stderr?.trim() || `${name} gave no answer.`)
  }
}
