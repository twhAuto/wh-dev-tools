// What Agent Hub starts on this computer beside the agents: short programs, a terminal, VS Code.
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import type { Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { promisify } from 'node:util'

import { environment } from '../../extension/lib/chat.js'
import { readSettings, root } from './settings.ts'

const run = promisify(execFile)

/** Where a command is, as a shell would find it, or null. */
export const which = (command: string, isRight = (_file: string) => true) => {
  for (const folder of (process.env.PATH ?? '').split(':').filter(Boolean)) {
    const file = path.join(folder, command)
    try {
      fs.accessSync(file, fs.constants.X_OK)
    } catch {
      continue
    }
    if (isRight(file)) {
      return file
    }
  }
  return null
}

/** Run a short command and return what it said. It may use little, and ends when it takes too long. */
export const ask = async (command: string[], { seconds = 30, memory = 2 } = {}) => {
  const limits = ['--user', '--scope', '--quiet', `--property=MemoryMax=${memory}G`, '--property=CPUQuota=200%', '--']
  const child = run('systemd-run', [...limits, ...command], {
    cwd: os.homedir(),
    env: environment() as NodeJS.ProcessEnv,
    timeout: seconds * 1000,
    maxBuffer: 16 * 1024 * 1024,
  })
  child.child.stdin?.end()
  return child
}

/** Talk to a program in JSON lines until `answer` returns something other than undefined. */
export const talk = <T>(command: string[], first: object, answer: (line: string, say: (m: object) => void) => T) =>
  new Promise<Exclude<T, undefined>>((resolve, reject) => {
    const scope = ['--user', '--scope', '--quiet', '--property=MemoryMax=2G', '--property=CPUQuota=200%', '--']
    const child = spawn('systemd-run', [...scope, ...command], {
      cwd: os.homedir(),
      env: environment() as NodeJS.ProcessEnv,
    })
    const timer = setTimeout(() => child.kill(), 60_000)
    const say = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
    child.stdin.on('error', () => {})
    child.stderr.resume()
    child.on('error', reject)
    child.on('close', () => {
      clearTimeout(timer)
      reject(new Error(`${command[0]} gave no answer.`)) // without effect when it did
    })
    readline.createInterface({ input: child.stdout }).on('line', line => {
      let said: T
      try {
        said = answer(line, say)
      } catch {
        return // not a message, or another one
      }
      if (said !== undefined) {
        resolve(said as Exclude<T, undefined>)
        child.stdin.end()
        setTimeout(() => child.kill(), 2000).unref()
      }
    })
    say(first)
  })

/**
 * The number of the user whose program made this connection, or null when Linux does not list it. A browser
 * on Windows is not in the list, or is there as root.
 */
export const userOf = ({ remoteAddress = '', remotePort = 0, localAddress = '', localPort = 0 }: Socket) => {
  const hex = (number: number, length: number) => number.toString(16).toUpperCase().padStart(length, '0')
  // The list has the bytes of an address backwards, and in the list of IPv6 something before them.
  const place = (address: string, port: number) => {
    const bytes = address.split('.').map(byte => hex(Number(byte), 2))
    return `${bytes.reverse().join('')}:${hex(port, 4)}`
  }
  const [from, to] = [place(remoteAddress, remotePort), place(localAddress, localPort)]
  for (const list of ['/proc/net/tcp', '/proc/net/tcp6'].filter(one => fs.existsSync(one))) {
    for (const line of fs.readFileSync(list, 'utf8').split('\n').slice(1)) {
      const [, local, remote, , , , , user] = line.trim().split(/\s+/)
      if (local?.endsWith(from) && remote.endsWith(to)) {
        return Number(user)
      }
    }
  }
  return null
}

/** The programs that have one of these files open, without those that know the folder given with that file. */
export const programsWithFiles = (owns: Map<string, string>) => {
  const names = new Map([...owns.keys()].map(name => [fs.existsSync(name) ? fs.realpathSync(name) : name, name]))
  return fs
    .readdirSync('/proc')
    .filter(name => /^\d+$/.test(name))
    .flatMap(pid => {
      const read = (what: string) => fs.readFileSync(`/proc/${pid}/${what}`, 'utf8')
      const named = (descriptor: string) => {
        try {
          return names.get(fs.readlinkSync(`/proc/${pid}/fd/${descriptor}`)) ?? []
        } catch {
          return [] // it was closed since
        }
      }
      try {
        const open = [...new Set(fs.readdirSync(`/proc/${pid}/fd`).flatMap(named))]
        if (open.length > 0) {
          const about = read('environ').split('\0')
          const start = Number(read('stat').split(') ').at(-1)!.split(' ')[19])
          const others = open.filter(name => !about.includes(`AGENT_HUB_PROGRAM=${owns.get(name)}`))
          return others.map(name => ({ name, pid, start }))
        }
      } catch {
        // It has ended, or belongs to somebody else.
      }
      return []
    })
}

/** The same for one file. A number of a program can be used again, but not with the same start. */
export const programsWithFile = (name: string, own: string) =>
  programsWithFiles(new Map([[name, own]])).map(({ pid, start }) => `${pid} ${start}`)

const start = (file: string, args: string[]) => {
  const child = spawn(file, args, {
    cwd: os.homedir(),
    env: environment() as NodeJS.ProcessEnv,
    detached: true,
    stdio: 'ignore',
  })
  child.on('error', () => {})
  child.unref()
}

export const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`

/**
 * Open a terminal window in which the owner goes on with a command, or say that there is none. Returns the
 * file that the window runs. It is gone when the command has ended or the window was closed.
 */
export const openTerminal = (command: string) => {
  const script = path.join(root(), `terminal-${randomUUID()}.sh`)
  const gone = 'rm -f -- "$0"'
  const lines = [
    ...[`trap '${gone}' EXIT`, 'cd', `export PATH=${quoted(process.env.PATH ?? '')}`],
    ...[`echo ${quoted(`$ ${command}`)}`, command, gone],
    'echo; read -rp "Done. Press Enter to close this window. "',
  ]
  fs.writeFileSync(script, `${lines.join('\n')}\n`, { mode: 0o600 })
  const windows = process.env.WSL_DISTRO_NAME && which('wt.exe')
  const linux = which('x-terminal-emulator')
  if (windows) {
    start(windows, ['-w', 'new', 'wsl.exe', '-d', process.env.WSL_DISTRO_NAME ?? '', '--', 'bash', script])
  } else if (linux && process.env.DISPLAY) {
    start(linux, ['-e', 'bash', script])
  } else {
    fs.rmSync(script)
    throw new Error(`There is no terminal to open. Type this in one: ${command}`)
  }
  return script
}

/** The file that an answer names, and the line in it. The name can be short, and is then in one of the folders. */
export const findFile = (href: string, folders: string[]) => {
  const [, name, line] = /^(?:file:\/\/)?(.*?)(?:(?:#L|:)(\d+).*)?$/s.exec(decodeURI(href)) ?? []
  const files = folders.map(folder => path.resolve(folder, name.replace(/^~(?=\/)/, os.homedir())))
  const file = files.find(one => fs.statSync(one, { throwIfNoEntry: false })?.isFile())
  if (!file) {
    throw new Error(`There is no file ${files[0]}.`)
  }
  return { file, line }
}

/** Open a file in VS Code, maybe at a line. */
export const openInCode = (file: string, line?: string) => {
  // The one inside VS Code's own terminals only works there.
  const code = which('code', one => !one.includes('.vscode-server'))
  if (!code) {
    throw new Error(`VS Code was not found. The file is ${file}.`)
  }
  start(code, ['--goto', line ? `${file}:${line}` : file])
}

/** Open a file that an answer links to. */
export const openFile = (href: string, folders: string[]) => {
  const { file, line } = findFile(href, folders)
  openInCode(file, line)
}

/** Open the address as a window of its own, and say whether that was possible. */
export const openWindow = (address: string) => {
  const edge = '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  const names = ['microsoft-edge', 'google-chrome', 'chromium']
  const found = fs.existsSync(edge) ? edge : names.map(name => which(name)).find(Boolean)
  const browser = readSettings().browser || found
  if (browser) {
    start(browser, [`--app=${address}`])
  }
  return Boolean(browser)
}
