// How much of their limits Claude Code and Codex have used. Each says so itself, without a message to a
// model. The values are kept in ~/agent-hub/usage.jsonl, to show how fast they rise.
import fs from 'node:fs'
import path from 'node:path'

import type { Usage } from '../shared/types.ts'
import { ask, talk } from './computer.ts'
import { root, writeWhole } from './settings.ts'

const KEPT = 60 * 24 * 60 * 60
const HOUR = 60 * 60
const DAY = 24 * HOUR
const SAME = 10 * 60 // the start of a limit can differ by a little each time

export type Reading = { at: number; agent: string; limit: string; length: number; used: number; resets: number }

const now = () => Date.now() / 1000
const nameOf = (seconds: number) => (seconds >= 7 * DAY ? 'week' : `${Math.round(seconds / HOUR)} hours`)

export const QUIET = [
  ...['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
  ...['--no-session-persistence', '--strict-mcp-config', '--setting-sources', 'user'],
  ...['--settings', '{"disableAllHooks":true}'],
]

export const readClaude = async (command: string[]): Promise<Reading[]> => {
  const request = (id: string) => ({ type: 'control_request', request_id: id, request: { subtype: id } })
  const limits = await talk([...command, ...QUIET], request('initialize'), (line, say) => {
    const { response } = JSON.parse(line)
    if (response.request_id === 'initialize') {
      say(request('get_usage'))
    }
    return response.request_id === 'get_usage' ? (response.response?.rate_limits ?? {}) : undefined
  })
  const lengths = { five_hour: 5 * HOUR, seven_day: 7 * DAY }
  return Object.entries(lengths).flatMap(([name, length]) => {
    const limit = limits[name]
    return limit?.resets_at
      ? [
          {
            ...{ at: now(), agent: 'Claude Code', limit: nameOf(length), length },
            ...{ used: limit.utilization_precise ?? limit.utilization, resets: Date.parse(limit.resets_at) / 1000 },
          },
        ]
      : []
  })
}

export const readCodex = async (command: string): Promise<Reading[]> => {
  const first = { id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-hub', version: '1' } } }
  const limits = await talk([command, 'app-server'], first, (line, say) => {
    const message = JSON.parse(line)
    if (message.id === 1) {
      say({ method: 'initialized' })
      say({ id: 2, method: 'account/rateLimits/read' })
    }
    return message.id === 2 ? (message.result?.rateLimits ?? {}) : undefined
  })
  return [limits.primary, limits.secondary].filter(Boolean).map(limit => {
    const length = limit.windowDurationMins * 60
    return { at: now(), agent: 'Codex', limit: nameOf(length), length, used: limit.usedPercent, resets: limit.resetsAt }
  })
}

/** Antigravity says it in words: a line for each limit, with what is left and when it starts again. */
export const readAntigravity = async (command: string): Promise<Reading[]> => {
  const { response } = JSON.parse((await ask([command, 'usage', '--json'])).stdout)
  const lengths: Record<string, number> = { 'Weekly Limit Remaining': 7 * DAY, 'Five Hour Limit Remaining': 5 * HOUR }
  return response.split('\n').flatMap((line: string) => {
    const [models, name, left, resets] = line.split('\t')
    const length = lengths[name]
    return models === 'Gemini Models' && length && resets
      ? [
          {
            ...{ at: now(), agent: 'Antigravity', limit: nameOf(length), length },
            ...{ used: 100 - Number.parseFloat(left), resets: Date.parse(resets) / 1000 },
          },
        ]
      : []
  })
}

const file = () => path.join(root(), 'usage.jsonl')

export const readings = (): Reading[] =>
  fs.existsSync(file())
    ? fs
        .readFileSync(file(), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line))
        .filter(({ at }) => at > now() - KEPT)
    : []

/** Write down new readings, and drop the old ones. */
export const keepReadings = (all: Reading[]) => writeWhole(file(), all.map(one => `${JSON.stringify(one)}\n`).join(''))

/** The latest reading of each limit that still counts, and how fast it rises. */
export const usageOf = (all: Reading[], time = now()): Usage[] => {
  const latest = new Map<string, Reading>()
  for (const one of all.filter(({ resets }) => resets > time)) {
    latest.set(`${one.agent} ${one.limit}`, one)
  }
  return [...latest.values()].map(last => {
    const { agent, limit, length, used, resets } = last
    const per = length > DAY ? 'day' : 'hour'
    const unit = per === 'day' ? DAY : HOUR
    // How fast it rose lately. Without enough readings, how fast it rose since the limit started.
    const isSame = (one: Reading) => one.agent === agent && one.limit === limit && Math.abs(one.resets - resets) < SAME
    const first = all.find(one => isSame(one) && one.at >= last.at - unit)
    const [from, since] =
      first && last.at - first.at > unit / 4 ? [first.used, last.at - first.at] : [0, last.at - (resets - length)]
    const rate = since > 0 ? Math.max(0, used - from) / since : 0
    const pace = since > unit / 4 ? { used: rate * unit, per, atReset: used + rate * (resets - last.at) } : null
    return { agent, limit, used, resets, pace } as Usage
  })
}
