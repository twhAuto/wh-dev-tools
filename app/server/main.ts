// The program behind the window. open.ts starts it, in limits of its own, and talks to it through a socket
// that only the owner of this computer can use.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { Hub } from './hub.ts'
import { socket } from './socket.ts'
import { Web } from './web.ts'

const LOOK = 30 * 1000
const REST = 10 * 60 * 1000 // without a window and without work for this long, it ends

// Where the installers of the agents put them. A new one is found without a restart.
process.env.PATH = [process.env.PATH, path.join(os.homedir(), '.local/bin'), path.join(os.homedir(), '.grok/bin')].join(
  ':',
)

const hub = new Hub()
const web = new Web(hub, path.join(import.meta.dirname, '../dist'))
await web.listen(hub.settings.port) // first, so that a second Agent Hub ends here and touches no session
await hub.start()
hub.watch()

const end = () => {
  hub.end()
  web.close()
  door.close()
  fs.rmSync(socket(), { force: true })
  setTimeout(() => process.exit(), 500) // the programs that have to stop are told by then
}

const door = http.createServer((request, response) => {
  response.end(request.url === '/window' ? web.invite() : String(hub.busy))
  if (request.url === '/end') {
    end()
  }
})
fs.rmSync(socket(), { force: true }) // of one that ended without a word
door.listen(socket(), () => fs.chmodSync(socket(), 0o600))

let last = Date.now()
setInterval(() => {
  if (hub.windows > 0 || hub.isAtWork) {
    last = Date.now()
  } else if (Date.now() - last > REST) {
    end()
  }
}, LOOK)
process.on('SIGTERM', end)
process.on('SIGINT', end)
