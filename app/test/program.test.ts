import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'

import { type Message, Program } from '../server/program.ts'
import { makeHome, removeHome, until } from './world.ts'

let home: string
let folder: string
let programs: Program[]

beforeEach(() => {
  home = makeHome().home
  folder = path.join(home, 'program')
  programs = []
})
afterEach(() => {
  programs.forEach(program => program.leave())
  removeHome(home)
})

const start = (script: string, limits: { memory: number; cores: number } | null = null) => {
  const command = [process.execPath, '-e', script]
  const program = Program.start({ folder, name: 'x', command, cwd: home, env: process.env, limits })
  programs.push(program)
  return program
}
const find = () => {
  const program = Program.find(folder)!
  programs.push(program)
  return program
}
const listen = (program: Program) => {
  const heard: string[] = []
  program.on('line', line => heard.push(line))
  program.on('sent', (message: Message) => heard.push(`sent ${message.say}`))
  program.on('ended', why => heard.push(`ended ${why}`))
  program.follow()
  return heard
}
const ECHO = "process.stdin.on('data', data => process.stdout.write(data))"

test('it goes on without Agent Hub, and the next one hears everything in the same order', async () => {
  const first = start(ECHO)
  const before = listen(first)
  first.send({ say: 'one' })
  await until(() => before.length === 1)
  first.send({ say: 'two' })
  await until(() => before.length === 2)
  first.leave()

  const second = find()
  const after = listen(second)
  assert.deepEqual(after, ['sent one', '{"say":"one"}', 'sent two', '{"say":"two"}'])
  second.send({ say: 'three' })
  await until(() => after.includes('{"say":"three"}'))
})

test('a program that is silent for a while has not ended', async () => {
  const first = start(ECHO)
  const before = listen(first)
  await wait(1200)
  first.leave()
  const second = find()
  const after = listen(second)
  await wait(1200)
  second.send({ say: 'still here' })
  await until(() => after.length === 1)
  assert.deepEqual([before, after], [[], ['{"say":"still here"}']])
})

test('a long message arrives whole, also when Agent Hub ends while the program is not reading yet', async () => {
  const long = { say: 'x'.repeat(1024 * 1024) }
  const whole = [JSON.stringify(long), '{"say":"short"}', '']
  const begin = (delay: number) => {
    const program = start(`setTimeout(() => { ${ECHO} }, ${delay})`)
    listen(program)
    program.send(long)
    program.send({ say: 'short' })
    program.leave()
  }
  const unsent = path.join(folder, 'unsent')
  const log = () => fs.readFileSync(path.join(folder, 'log'), 'utf8').split('\n')
  begin(300)
  assert.ok(!fs.existsSync(unsent)) // Agent Hub waited for it
  await until(() => log().length === 3)
  assert.deepEqual(log(), whole)
  find().stop()

  begin(3500)
  assert.ok(fs.existsSync(unsent)) // Agent Hub could not wait that long, and the next one sends the rest
  const second = find()
  listen(second)
  assert.ok(second.isSending)
  await until(() => log().length === 3)
  assert.deepEqual(log(), whole)
  assert.ok(!second.isSending && !fs.existsSync(unsent))
})

test('a message to a program that is still starting is not lost when Agent Hub ends', async () => {
  const slow = path.join(home, 'slow')
  fs.mkdirSync(slow)
  fs.writeFileSync(path.join(slow, 'sh'), '#!/bin/bash\nsleep 0.3\nexec /bin/sh "$@"\n', { mode: 0o755 })
  const env = { ...process.env, PATH: `${slow}:${process.env.PATH}` }
  const first = Program.start({
    ...{ folder, name: 'x', command: [process.execPath, '-e', ECHO], cwd: home, env, limits: null },
  })
  first.send({ say: 'one' })
  first.leave()
  await until(() => fs.readFileSync(path.join(folder, 'log'), 'utf8') === '{"say":"one"}\n')
  programs.push(Program.find(folder)!)
})

test('what it writes while nobody reads is not lost, and neither is its end', async () => {
  const first = start("setTimeout(() => console.log('late'), 200)")
  listen(first)
  first.leave()
  await until(() => fs.readFileSync(path.join(folder, 'log'), 'utf8'))
  const second = find()
  const heard = listen(second)
  await until(() => heard.length === 2)
  assert.deepEqual(heard, ['late', 'ended unknown'])
})

test('a long message arrives whole, and so does a long line', async () => {
  const program = start(ECHO)
  const heard = listen(program)
  const say = 'ä'.repeat(1_500_000)
  program.send({ say })
  await until(() => heard.length === 1)
  assert.equal(JSON.parse(heard[0]).say, say)
})

test('a line counts only when it is complete', async () => {
  const program = start("process.stdout.write('ha'); setTimeout(() => process.stdout.write('lf\\n'), 300)")
  const heard = listen(program)
  await until(() => heard.length > 0)
  assert.equal(heard[0], 'half')
})

test('its end comes with the exit code and its last words', async () => {
  const program = start("console.error('out of memory'); console.log('bye'); process.exitCode = 3")
  const heard = listen(program)
  await until(() => heard.length === 2)
  assert.deepEqual(heard, ['bye', 'ended 3'])
  assert.equal(program.words(), 'out of memory')
})

test('it runs in limits of its own, and stop ends everything that it started', async () => {
  const program = start("require('child_process').spawn('sleep', ['77']); console.log('ready')", {
    memory: 3,
    cores: 2,
  })
  const heard = listen(program)
  await until(() => heard.length === 1)
  const given = fs.readFileSync(path.join(home, 'started'), 'utf8')
  for (const limit of ['--scope', '--slice=agenthubapp.slice', 'MemoryMax=3G', 'CPUQuota=200%', 'agent-hub-x-']) {
    assert.ok(given.includes(limit), limit)
  }
  const sleeps = () =>
    fs.readdirSync('/proc').filter(pid => {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8') === 'sleep\x0077\0'
      } catch {
        return false
      }
    }).length
  await until(() => sleeps() === 1)
  program.stop()
  await until(() => heard.length === 2 && sleeps() === 0)
})

test('others on this computer cannot read what is said', () => {
  listen(start(ECHO))
  const open = fs.readdirSync(folder).filter(file => fs.statSync(path.join(folder, file)).mode & 0o077)
  assert.deepEqual(open, [])
  assert.equal(fs.statSync(folder).mode & 0o077, 0)
})

test('there is nothing to go on with in an empty folder', () => {
  assert.equal(Program.find(folder), null)
})
