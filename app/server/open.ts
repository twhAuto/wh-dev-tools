// The command of the owner: opens a window, and starts Agent Hub for it if it does not run.
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

import { environment } from '../../extension/lib/chat.js'
import { openWindow } from './computer.ts'
import { root } from './settings.ts'
import { socket } from './socket.ts'

const HELP = `agent-hub            opens Agent Hub in a window of its own
agent-hub address    shows an address for a browser; it works once, within a minute
agent-hub restart    starts it again, for example after an update, and opens a window; agents at work go on
agent-hub end        ends it; agents at work go on`

const UNIT = 'agent-hub-app.scope'
const LIMITS = ['--property=MemoryMax=1G', '--property=MemorySwapMax=0', '--property=CPUQuota=200%']

const tell = (what: string) =>
  new Promise<string | null>(resolve => {
    const request = http.get({ socketPath: socket(), path: `/${what}` }, reply => {
      let said = ''
      reply.on('data', data => {
        said += data
      })
      reply.on('end', () => resolve(said))
    })
    request.on('error', () => resolve(null)) // it does not run
  })

const isRunning = () =>
  new Promise<boolean>(resolve => {
    execFile('systemctl', ['--user', 'is-active', '--quiet', UNIT], error => resolve(!error))
  })

/** Wait until it has ended, because only then another one can have the name of its scope. */
const isGone = async () => {
  for (let time = 0; time < 50 && (await isRunning()); time++) {
    await wait(100)
  }
}

const start = async () => {
  const log = path.join(root(), 'app.log')
  fs.mkdirSync(root(), { recursive: true, mode: 0o700 })
  const out = fs.openSync(log, 'w', 0o600)
  const scope = ['--user', '--scope', '--quiet', '--collect', `--unit=${UNIT}`, ...LIMITS, '--']
  const child = spawn('systemd-run', [...scope, process.execPath, path.join(import.meta.dirname, 'main.ts')], {
    cwd: root(),
    env: environment() as NodeJS.ProcessEnv,
    detached: true,
    stdio: ['ignore', out, out],
  })
  let hasEnded = false
  child.on('exit', () => {
    hasEnded = true
  })
  child.unref()
  while (!hasEnded) {
    await wait(100)
    if ((await tell('')) !== null) {
      return
    }
  }
  throw new Error(`Agent Hub did not start:\n${fs.readFileSync(log, 'utf8').trim()}`)
}

const [what = 'window'] = process.argv.slice(2)
if (!['window', 'address', 'restart', 'end'].includes(what)) {
  console.log(HELP)
  process.exit(what === 'help' ? 0 : 1)
}
try {
  if (what === 'restart' || what === 'end') {
    const busy = Number(await tell('end'))
    await isGone()
    if (what === 'end' && busy > 0) {
      console.log(`Still at work: ${busy}. Open Agent Hub again to see or stop them.`)
    }
  }
  if (what !== 'end') {
    if ((await tell('')) === null) {
      await start()
    }
    const address = await tell('window')
    if (what === 'address' || !openWindow(address ?? '')) {
      console.log(address)
    }
  }
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}
