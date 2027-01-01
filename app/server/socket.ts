import os from 'node:os'
import path from 'node:path'

/** Where open.ts reaches the running program. Only the owner can read this folder. */
export const socket = () =>
  path.join(process.env.XDG_RUNTIME_DIR ?? path.join(os.homedir(), 'agent-hub'), 'agent-hub.sock')
