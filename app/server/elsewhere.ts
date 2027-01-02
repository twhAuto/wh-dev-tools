// What Claude Code and Codex do in sessions that are open in a terminal or in VS Code.
import fs from 'node:fs/promises'

import { readLog } from '../../extension/lib/history.js'
import { runningClaudes } from '../../extension/lib/hub.js'
import { programsWithFile } from './computer.ts'

const QUIET = 10 * 60 * 1000 // a log of Codex without a word for so long belongs to a task that has ended
const END = 256 * 1024
const STATES = new Map([
  ['busy', 'working'],
  ['waiting', 'waiting'],
] as const)

/** A session of Codex: its log, and the folder of the program with which Agent Hub goes on with it. */
type Thread = { id: string; log: string; own: string }

/** Codex notes the start and the end of each task in the log. */
const isAtWork = async ({ log, own }: Thread) => {
  const file = await fs.stat(log).catch(() => null)
  if (!file || Date.now() - file.mtimeMs > QUIET) {
    return false
  }
  const { entries } = await readLog(log, null, END)
  const notes = entries.map(({ type, payload }) => (type === 'event_msg' ? payload?.type : null))
  const last = notes.findLast(one => /^(task_started|task_complete|turn_aborted)$/.test(one ?? ''))
  // After much work, the start is too far back. A program that crashed has noted no end.
  return (last ?? 'task_started') === 'task_started' && programsWithFile(log, own).length > 0
}

/** The sessions that are at work or wait for the owner in another program, by the ID that this one gave them. */
export const lookElsewhere = async (threads: Thread[]) => {
  const claudes = (await runningClaudes()).map(({ sessionId, status }) => [sessionId, STATES.get(status)] as const)
  const codexes = threads.map(async one => [one.id, (await isAtWork(one)) ? 'working' : undefined] as const)
  return new Map([...claudes, ...(await Promise.all(codexes))].filter(([, state]) => state))
}
