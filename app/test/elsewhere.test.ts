// What other programs do with their sessions. Small programs stand for them here.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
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
  const program = spawn('sleep', ['60'], { stdio: [file ? fs.openSync(file, 'r') : 'ignore', 'ignore', 'ignore'] })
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
  const say = (type: string) => `${JSON.stringify({ type: 'event_msg', payload: { type } })}\n`
  const words = `${JSON.stringify({ type: 'response_item', payload: { type: 'message', text: 'task_complete' } })}\n`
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
    thread('quiet', started, { age: 11 * 60 }),
    { id: 'gone', log: path.join(home, 'none'), own: '' },
  ]
  assert.deepEqual([...(await lookElsewhere(threads)).keys()], ['first', 'next', 'long'])
})
