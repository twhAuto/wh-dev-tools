'use strict'
// The tasks that the task runner split between workers, read from the folder that it keeps of each.
const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')

const { startOf } = require('./hub')

const SHOWN = 10 // the list shows the latest tasks; the folders of all stay

const runsFolder = () => path.join(os.homedir(), 'agent-hub/runs')
const partFolder = (run, part) => path.join(runsFolder(), run, part)

const readJson = file => fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null)

const readPart = async (run, { name, agent, minutes: limit }, isRunning) => {
  const record = await readJson(path.join(partFolder(run, name), 'record.json'))
  if (record) {
    return { name, agent, limit, state: record.result, minutes: Math.floor(record.seconds / 60), reason: record.reason ?? '' }
  }
  const brief = await fs.stat(path.join(partFolder(run, name), 'brief.txt')).catch(() => null) // written when the worker starts
  const state = brief ? (isRunning ? 'working' : 'stopped') : isRunning ? 'waiting' : 'not_started'
  return { name, agent, limit, state, minutes: state === 'working' ? Math.floor((Date.now() - brief.mtimeMs) / 60_000) : 0, reason: '' }
}

const stateOf = (run, isRunning) => {
  if (isRunning) {
    return 'at work'
  }
  if (!run || run.result === 'running') {
    return 'stopped' // its runner ended without a word
  }
  const check = run.checks?.at(-1)
  return run.result !== 'joined' ? run.result : check ? `check ${check.result}` : 'joined, not checked'
}

/** One split task with its parts, or null when there is none of this name. */
const readRun = async name => {
  const [plan, run] = await Promise.all(['plan.json', 'run.json'].map(file => readJson(path.join(runsFolder(), name, file))))
  if (!plan) {
    return null
  }
  const isRunning = run?.result === 'running' && (await startOf(run.process.pid)) === run.process.start
  const { ticket, branch } = plan
  const parts = await Promise.all(plan.parts.map(part => readPart(name, part, isRunning)))
  const session = run?.session ?? null // the Claude Code session that started it
  return { name, ticket, branch, session, isRunning, state: stateOf(run, isRunning), reason: run?.reason ?? '', parts }
}

/** The latest split tasks, newest first. Their names start with the time. */
const readRuns = async () => {
  const names = await fs.readdir(runsFolder()).catch(() => [])
  return (await Promise.all(names.sort().slice(-SHOWN).reverse().map(name => readRun(name).catch(() => null)))).filter(Boolean)
}

/** End a worker. The task runner reads the file and counts the part as failed, however the worker ends. */
const stopWorker = async (run, part) => {
  const note = path.join(partFolder(run, part), 'stopped')
  await fs.writeFile(note, '')
  try {
    await promisify(execFile)('systemctl', ['--user', 'stop', `agent-hub-${run}-${part}.scope`])
  } catch (error) {
    if (error.code !== 5) { // 5: it has ended already
      await fs.rm(note) // it goes on
      throw error
    }
  }
}

module.exports = { partFolder, readRun, readRuns, runsFolder, stopWorker }
