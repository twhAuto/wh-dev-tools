import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import {
  type Reading,
  keepReadings,
  readAntigravity,
  readClaude,
  readCodex,
  readings,
  usageOf,
} from '../server/usage.ts'
import { hideAgents, makeHome, removeHome } from './world.ts'

const HOUR = 3600
const DAY = 24 * HOUR
const START = 1_800_000_000
const read = (at: number, used: number, more: Partial<Reading> = {}): Reading => ({
  ...{ at: START + at, agent: 'Codex', limit: 'week', length: 7 * DAY, used, resets: START + 7 * DAY, ...more },
})
const paceOf = (all: Reading[], at: number) => usageOf(all, START + at)[0]?.pace
const near = (value: number | undefined, expected: number) => assert.ok(Math.abs(value! - expected) < 0.01, `${value}`)

let home: string
beforeEach(() => {
  home = makeHome().home
  hideAgents(home)
})
afterEach(() => removeHome(home))

/** A program that answers each line as the script says. */
const program = (script: string) => {
  const file = path.join(home, 'agent')
  fs.writeFileSync(file, `#!/usr/bin/env node\n${script}`, { mode: 0o755 })
  return file
}
const short = (all: Reading[]) => all.map(({ agent, limit, used, resets }) => [agent, limit, used, resets])
const DATE = '2027-01-04T03:00:00Z'
const RESETS = Date.parse(DATE) / 1000

test('Claude Code says what was used, after it has started', async () => {
  const claude = program(`
    let isReady = false
    const say = response => console.log(JSON.stringify({ type: 'control_response', response }))
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { request_id, request } = JSON.parse(line)
      console.log('a warning'); console.log('{"type":"system"}')
      if (request.subtype === 'get_usage' && isReady) {
        const five_hour = { utilization: 39, utilization_precise: 39.4, resets_at: '${DATE}' }
        const seven_day = { utilization: 64, resets_at: '${DATE}' }
        say({ request_id, response: { rate_limits: { five_hour, seven_day, seven_day_opus: null } } })
      }
      isReady = request.subtype === 'initialize'
      isReady && say({ request_id, response: { models: [] } })
    })`)
  assert.deepEqual(short(await readClaude([claude])), [
    ['Claude Code', '5 hours', 39.4, RESETS],
    ['Claude Code', 'week', 64, RESETS],
  ])
})

test('Codex names the limits that it has', async () => {
  const [week, ...more] = await readCodex('codex')
  assert.deepEqual([week.agent, week.limit, week.length, week.used, more], ['Codex', 'week', 7 * DAY, 7, []])
})

test('Antigravity says in words what is left', async () => {
  const response = [
    'Model\tLimit\tLeft\tResets',
    `Gemini Models\tWeekly Limit Remaining\t88%\t${DATE}`,
    `Gemini Models\tFive Hour Limit Remaining\t50%\t${DATE}`,
    `Other Models\tWeekly Limit Remaining\t10%\t${DATE}`,
    'Gemini Models\tCredits\t3\t',
  ].join('\n')
  const agy = program(`console.log(${JSON.stringify(JSON.stringify({ response }))})`)
  assert.deepEqual(short(await readAntigravity(agy)), [
    ['Antigravity', 'week', 12, RESETS],
    ['Antigravity', '5 hours', 50, RESETS],
  ])
})

test('an agent that gives no answer is an error, and not a limit without use', async () => {
  await assert.rejects(readClaude([program('')]), /gave no answer/)
  await assert.rejects(readAntigravity(program('console.log("signed out")')))
})

test('readings are kept for two months, where only the owner can read them', () => {
  assert.deepEqual(readings(), [])
  const time = Date.now() / 1000
  const [old, last] = [61 * DAY, DAY].map(ago => ({ ...read(0, 5), at: time - ago }))
  keepReadings([old, last])
  assert.deepEqual(readings(), [last])
  assert.equal(fs.statSync(path.join(home, 'agent-hub/usage.jsonl')).mode & 0o077, 0)
})

test('the pace comes from the last day, and says where it ends', () => {
  const all = [read(0, 0), read(2 * DAY, 10), read(3 * DAY, 30)]
  const pace = paceOf(all, 3 * DAY)
  assert.equal(pace?.per, 'day')
  near(pace?.used, 20)
  near(pace?.atReset, 110)
})

test('one reading is enough to know the pace since the limit started', () => {
  const pace = paceOf([read(4 * DAY, 40)], 4 * DAY)
  near(pace?.used, 10)
  near(pace?.atReset, 70)
  assert.equal(paceOf([read(HOUR, 1)], HOUR), null) // too early to say
})

test('a short limit counts in hours', () => {
  const short = { limit: '5 hours', length: 5 * HOUR, resets: START + 5 * HOUR }
  const pace = paceOf([read(HOUR, 10, short), read(2 * HOUR, 40, short)], 2 * HOUR)
  assert.deepEqual([pace?.per, Math.round(pace!.used), Math.round(pace!.atReset)], ['hour', 30, 130])
})

test('what was used before the limit started again does not count', () => {
  const before = read(-HOUR, 90, { resets: START })
  const jitter = read(6.9 * HOUR, 7, { resets: START + 7 * DAY + 2 })
  const pace = paceOf([before, read(0, 0), jitter], 7 * HOUR)
  assert.ok(pace!.used > 0)
  assert.deepEqual(usageOf([before], START + HOUR), []) // it has started again since, and nobody looked yet
})

test('each limit of each agent is shown once, with its latest value', () => {
  const all = [read(DAY, 1), read(DAY, 5, { agent: 'Claude Code' }), read(2 * DAY, 3)]
  assert.deepEqual(
    usageOf(all, START + 2 * DAY).map(({ agent, used }) => [agent, used]),
    [
      ['Codex', 3],
      ['Claude Code', 5],
    ],
  )
})
