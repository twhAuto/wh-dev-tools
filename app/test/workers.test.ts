import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { Worker, listRuns } from '../server/workers.ts'
import type { Item } from '../shared/types.ts'
import { CLAUDE, makeHome, removeHome } from './world.ts'

const NAME = '20270102-120000-ah-5'
let home: string
let folder: string

const write = (file: string, value: unknown) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true })
  fs.writeFileSync(path.join(folder, file), text)
}
const start = () => fs.readFileSync(`/proc/${process.pid}/stat`, 'utf8').split(') ')[1].split(' ')[19]

beforeEach(() => {
  home = makeHome().home
  folder = path.join(home, 'agent-hub/runs', NAME)
  const parts = [
    { name: 'pot', agent: 'claude', minutes: 20 },
    { name: 'cup', agent: 'codex', minutes: 10 },
  ]
  write('plan.json', { ticket: 'AH-5', branch: 'feat/ah-5-tea-pot', parts })
  write('run.json', { session: CLAUDE, result: 'running', process: { pid: process.pid, start: start() } })
  write('pot/brief.txt', 'Make a pot')
})
afterEach(() => removeHome(home))

const line = (value: object) => `${JSON.stringify(value)}\n`
const say = (text: string) => line({ type: 'assistant', message: { id: text, content: [{ type: 'text', text }] } })
const texts = (items: Item[]) => items.flatMap(item => ('text' in item ? [item.text] : []))

test('the split tasks are listed with what their workers do', async () => {
  const [run] = await listRuns()
  assert.deepEqual([run.title, run.session, run.state, run.isRunning], ['AH-5: tea pot', CLAUDE, 'at work', true])
  assert.deepEqual(
    run.parts.map(({ about }) => about),
    ['at work, 0 of 20 min', 'waits for its turn'],
  )
})

test('a worker is shown while it works, and to its end', async () => {
  const worker = (await Worker.find(NAME, 'pot'))!
  assert.deepEqual(texts(worker.items), ['Make a pot'])
  write('pot/stdout.log', say('One') + say('Two').slice(0, 20))
  await worker.follow()
  assert.deepEqual(texts(worker.items), ['Make a pot', 'One'])
  write('pot/stdout.log', say('One') + say('Two') + line({ type: 'result', subtype: 'success', result: 'Two' }))
  write('pot/record.json', { result: 'passed', seconds: 130 })
  await worker.follow()
  await worker.follow()
  assert.deepEqual(texts(worker.items), ['Make a pot', 'One', 'Two', 'Claude, passed, 2 min.'])
  const state = { kind: 'worker', is: 'idle', name: 'pot', agent: 'claude', about: 'passed, 2 min' }
  assert.deepEqual(worker.state(), state)
})

test('a worker that failed shows its last words', async () => {
  write('pot/stderr.log', 'No login')
  write('pot/record.json', { result: 'failed', seconds: 1, reason: 'See stderr.log' })
  const worker = (await Worker.find(NAME, 'pot'))!
  const note = worker.items.at(-1) as Extract<Item, { kind: 'note' }>
  assert.ok(note.isError)
  assert.match(note.text, /See stderr\.log\nNo login/)
})

test('the steps of Codex are shown, too', async () => {
  write('cup/brief.txt', 'Make a cup')
  write('cup/stdout.log', line({ type: 'item.completed', item: { id: '1', type: 'agent_message', text: 'Done' } }))
  assert.deepEqual(texts((await Worker.find(NAME, 'cup'))!.items), ['Make a cup', 'Done'])
})

test('only what is there can be shown', async () => {
  for (const [run, part] of [
    [NAME, 'lid'],
    ['gone', 'pot'],
    ['../runs', 'pot'],
    [`../runs/${NAME}`, 'pot'],
    ['..', 'pot'],
  ]) {
    assert.equal(await Worker.find(run, part), null)
  }
})

test('to stop a worker, the runner is told and its programs end', async () => {
  const worker = (await Worker.find(NAME, 'pot'))!
  fs.writeFileSync(path.join(home, `agent-hub-${NAME}-pot.scope`), '')
  await assert.rejects(worker.stop()) // the stand-in knows no such program
  assert.ok(!fs.existsSync(path.join(folder, 'pot/stopped'))) // so the worker goes on
})

test('a worker that is done cannot be stopped', async () => {
  write('pot/record.json', { result: 'passed', seconds: 130 })
  const worker = (await Worker.find(NAME, 'pot'))!
  await assert.rejects(worker.stop(), /not at work any more/)
  assert.ok(!fs.existsSync(path.join(folder, 'pot/stopped')))
})
