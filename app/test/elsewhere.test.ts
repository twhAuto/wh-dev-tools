// What other programs do with their sessions. Small programs stand for them here.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { lookElsewhere } from '../server/elsewhere.ts'
import { makeHome, removeHome } from './world.ts'

let home: string
let programs: ChildProcess[]

beforeEach(() => {
  ;({ home } = makeHome())
  programs = []
  fs.mkdirSync(path.join(home, '.claude/sessions'), { recursive: true })
})
afterEach(() => {
  programs.forEach(one => one.kill())
  removeHome(home)
})

/** A program that runs, with a file open if there is one. */
const run = (file?: string) => {
  const open = file ? fs.openSync(file, 'r') : null
  const program = spawn('sleep', ['60'], { stdio: [open ?? 'ignore', 'ignore', 'ignore'] })
  open !== null && fs.closeSync(open) // or this program has it open as well
  programs.push(program)
  return program
}
const startOf = (pid: number) => fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[19]
const note = (sessionId: string, more: object, pid = run().pid!) =>
  fs.writeFileSync(
    path.join(home, '.claude/sessions', `${sessionId}.json`),
    JSON.stringify({ sessionId, pid, procStart: startOf(pid), ...more }),
  )

test('a session of Claude Code says itself what it does, as long as its program runs', async () => {
  note('pot', { status: 'busy' })
  note('cup', { status: 'waiting', waitingFor: 'permission prompt' })
  note('lid', { status: 'idle' })
  note('old', {}) // an older version
  note('odd', { status: 'constructor' })
  note('gone', { status: 'busy', procStart: '1' }) // its number belongs to another program now
  const found = await lookElsewhere([])
  assert.deepEqual([...found].sort(), [
    ['cup', 'waiting'],
    ['pot', 'working'],
  ])
})

test('a session of Codex is at work from the start of a task to its end', async () => {
  const entry = (more: object, ago = -1) =>
    `${JSON.stringify({ timestamp: new Date(Date.now() - ago * 1000), ...more })}\n`
  const say = (type: string, ago?: number) => entry({ type: 'event_msg', payload: { type } }, ago)
  const words = entry({ type: 'response_item', payload: { type: 'message', text: 'task_complete' } })
  const old = entry({ type: 'response_item', payload: { type: 'message', text: 'pot' } }, 3600)
  const thread = (id: string, text: string, { isOpen = true, age = 0 } = {}) => {
    const log = path.join(home, `${id}.jsonl`)
    fs.writeFileSync(log, text)
    isOpen && run(log)
    fs.utimesSync(log, Date.now() / 1000, Date.now() / 1000 - age)
    return { id, log, own: '' }
  }
  const started = say('task_started')
  const threads = [
    thread('first', started + words),
    thread('next', started + say('task_complete') + started),
    thread('long', started + words.repeat(4000)), // the start is far back
    thread('done', started + say('task_complete') + words),
    thread('stopped', started + say('turn_aborted')),
    thread('crashed', started, { isOpen: false }),
    thread('quiet', started, { age: 11 * 60 }), // a long command of this program
    thread('quiet and long', started + words.repeat(4000), { age: 11 * 60 }),
    thread('opened again', say('task_started', 3600), { age: 11 * 60 }), // after a crash, by another program
    thread('opened again and long', say('task_started', 3600) + old.repeat(4000), { age: 11 * 60 }),
    { id: 'gone', log: path.join(home, 'none'), own: '' },
  ]
  const found = async () => [...(await lookElsewhere(threads)).keys()]
  assert.deepEqual(await found(), ['first', 'next', 'long', 'quiet', 'quiet and long'])
  await Promise.all(programs.map(one => one.kill() && once(one, 'exit')))
  assert.deepEqual(await found(), [])
})
