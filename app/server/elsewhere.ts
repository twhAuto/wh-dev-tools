// What Claude Code and Codex do in sessions that are open in a terminal or in VS Code.
import fs from 'node:fs/promises'
import os from 'node:os'

import { readLog } from '../../extension/lib/history.js'
import { runningClaudes } from '../../extension/lib/hub.js'
import { programsWithFiles } from './computer.ts'

const QUIET = 10 * 60 * 1000
const END = 256 * 1024
const TICKS = 100 // in a second, in which Linux counts the start of a program
const STATES = new Map([
  ['busy', 'working'],
  ['waiting', 'waiting'],
] as const)

/** A session of Codex: its log, and the folder of the program with which Agent Hub goes on with it. */
type Thread = { id: string; log: string; own: string }

/** Codex notes the start and the end of each task in the log. `starts` are those of the programs that have it open. */
const isAtWork = async (log: string, starts: number[]) => {
  const { entries } = await readLog(log, null, END)
  const isNote = ({ type, payload }: (typeof entries)[number]) =>
    type === 'event_msg' && /^(task_started|task_complete|turn_aborted)$/.test(payload?.type)
  const last = entries.findLast(isNote)
  if (last && last.payload.type !== 'task_started') {
    return false
  }
  // A program that crashed has noted no end, and the next one only opens the log. A long command says nothing
  // for a long time, but then the task is one of this program. After much work, its start is too far back.
  const since = Date.parse((last ?? entries[0])?.timestamp)
  const booted = Date.now() - os.uptime() * 1000
  const isOfThese = starts.some(start => since >= booted + (start / TICKS) * 1000)
  return isOfThese || Date.now() - (await fs.stat(log)).mtimeMs < QUIET
}

/** The sessions that are at work or wait for the owner in another program, by the ID that this one gave them. */
export const lookElsewhere = async (threads: Thread[]) => {
  const claudes = (await runningClaudes()).map(({ sessionId, status }) => [sessionId, STATES.get(status)] as const)
  const open = programsWithFiles(new Map(threads.map(({ log, own }) => [log, own])))
  const codexes = threads.map(async ({ id, log }) => {
    const starts = open.filter(({ name }) => name === log).map(({ start }) => start)
    const isIt = starts.length > 0 && (await isAtWork(log, starts).catch(() => false)) // the log can be gone
    return [id, isIt ? 'working' : undefined] as const
  })
  return new Map([...claudes, ...(await Promise.all(codexes))].filter(([, state]) => state))
}
