'use strict'
// The earlier messages of a session, from the end of its log.
const fs = require('node:fs/promises')

const { Items, textOf } = require('./items')

const TAIL = 4 * 1024 * 1024 // a log can hold weeks of work
const SHOWN = 80

const isHuman = entry =>
  !entry.isMeta && !entry.isCompactSummary && !entry.isVisibleInTranscriptOnly &&
  (entry.origin?.kind ?? 'human') === 'human'

/** What the person typed, without what programs added to it. */
const typed = content =>
  textOf(content)
    .replace(/<(system-reminder|ide_[a-z_]+|local-command-[a-z]+)>[\s\S]*?<\/\1>/g, '')
    .replace(/<command-name>([\s\S]*?)<\/command-name>/g, '$1')
    .replace(/<command-(?:message|args)>[\s\S]*?<\/command-(?:message|args)>/g, '')
    .trim()

const readEnd = async log => {
  const file = await fs.open(log)
  try {
    const { size } = await file.stat()
    const start = Math.max(0, size - TAIL)
    const { buffer, bytesRead } = await file.read(Buffer.alloc(size - start), 0, size - start, start)
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n')
    return start > 0 ? lines.slice(1) : lines
  } finally {
    await file.close()
  }
}

/** The last items of the session, up to a time. A tool that never answered was stopped. */
const readHistory = async (log, until = Infinity) => {
  const items = new Items()
  for (const line of await readEnd(log)) {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue // the last line, while it is being written
    }
    if (Date.parse(entry.timestamp) >= until) {
      break
    }
    const { attachment } = entry
    if (attachment?.type === 'queued_command' && attachment.origin?.kind === 'human') {
      items.add('you', { text: typed(attachment.prompt) }) // sent while Claude was working
    }
    if (entry.isSidechain || !entry.message) {
      continue
    }
    if (entry.type === 'assistant') {
      items.assistant(entry.message)
    } else if (entry.type === 'user') {
      items.results(entry.message)
      const text = isHuman(entry) && !entry.toolUseResult ? typed(entry.message.content) : ''
      if (text && !text.startsWith('[Request interrupted')) {
        items.add('you', { text })
      }
    }
  }
  const shown = items.list.slice(-SHOWN)
  return shown.map(item => (item.state === 'running' ? { ...item, state: 'stopped' } : item))
}

module.exports = { readHistory, typed }
