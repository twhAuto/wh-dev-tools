// A made-up computer for the tests: a home of its own, and stand-ins for the programs that are started.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const STUBS = path.join(import.meta.dirname, 'stubs')
const PATIENCE = 5000

export const FAKE = path.join(import.meta.dirname, '../../extension/test/fake-claude.js')
export const CLAUDE = '11111111-2222-4333-8444-555555555555' // the session that the stand-in names

/** Start a new home, with a project in it, and return its folder. */
export const makeHome = () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-')))
  process.env.HOME = home
  process.env.PATH = [STUBS, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':')
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.XAI_API_KEY
  process.env.WSL_DISTRO_NAME = 'Test'
  const project = path.join(home, 'tea')
  fs.mkdirSync(project)
  fs.writeFileSync(path.join(home, 'claude-version'), '2.0.0 (Claude Code)\n')
  fs.writeFileSync(path.join(home, 'claude-login'), '{"loggedIn": true}')
  fs.writeFileSync(path.join(home, 'github.json'), '[]')
  fs.writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ projects: [] }))
  return { home, project }
}

/** Leave only the stand-ins: no agent of this computer is found. */
export const hideAgents = (home: string) => {
  fs.symlinkSync(process.execPath, path.join(home, 'node'))
  process.env.PATH = [STUBS, '/usr/bin', '/bin', home].join(':')
}

/** Remove the home, and end what was started in it. */
export const removeHome = (home: string) => {
  for (const pid of fs.readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    try {
      if (
        fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`HOME=${home}`) &&
        +pid !== process.pid
      ) {
        process.kill(+pid)
      }
    } catch {
      // It has ended, or belongs to somebody else.
    }
  }
  execFileSync('rm', ['-rf', home])
}

/** Wait until something is so. */
export const until = async <T>(look: () => T, what = look.toString()): Promise<NonNullable<T>> => {
  const end = Date.now() + PATIENCE
  while (Date.now() < end) {
    const found = look()
    if (found) {
      return found
    }
    await wait(10)
  }
  throw new Error(`This did not happen: ${what}`)
}
