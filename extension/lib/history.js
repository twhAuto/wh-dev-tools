'use strict'
// The earlier messages of a session, from the end of its log.
const fs = require('node:fs/promises')

const { Items, sentIn, textOf } = require('./items')

const TAIL = 4 * 1024 * 1024 // a log can hold weeks of work
const LONGEST = 32 * 1024 * 1024 // with pictures, the end of it can hold little else
const NEW = 64 * 1024 * 1024 // and a long task with pictures a lot since the last look
const SHOWN = 80

const isHuman = entry =>
  !entry.isMeta && !entry.isCompactSummary && !entry.isVisibleInTranscriptOnly &&
  (entry.origin?.kind ?? 'human') === 'human' && !hasResults(entry.message)
/** The results of tools come as a message of the user as well. */
const hasResults = ({ content }) => Array.isArray(content) && content.some(({ type }) => type === 'tool_result')

/** What the person typed, without what programs added to it. */
const typed = content =>
  textOf(content)
    .replace(/<(system-reminder|ide_[a-z_]+|local-command-[a-z]+)>[\s\S]*?<\/\1>/g, '')
    .replace(/<command-name>([\s\S]*?)<\/command-name>/g, '$1')
    .replace(/<command-(?:message|args)>[\s\S]*?<\/command-(?:message|args)>/g, '')
    .trim()

const parse = line => {
  try {
    return [JSON.parse(line)]
  } catch {
    return []
  }
}

/**
 * The entries of a log after a place in it, without a line that is still being written, and where they end.
 * Without a place, these are the last ones, and `isAll` says whether there are no others.
 * @param {string} log
 * @param {number | null} [from]
 * @param {number} [tail]
 */
const readLog = async (log, from = null, tail = TAIL) => {
  const file = await fs.open(log)
  try {
    const { size } = await file.stat()
    const start = Math.max(from ?? 0, size - (from === null ? tail : NEW))
    const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.max(0, size - start)), 0, null, start)
    const whole = buffer.subarray(0, bytesRead).lastIndexOf('\n') + 1
    const lines = buffer.toString('utf8', 0, whole).split('\n')
    const last = parse(buffer.toString('utf8', whole, bytesRead))
    return {
      entries: [...lines.slice(start > (from ?? 0) ? 1 : 0).flatMap(parse), ...last],
      end: start + (last.length ? bytesRead : whole),
      isAll: start === 0,
    }
  } finally {
    await file.close()
  }
}

/**
 * The last entries of a log, like `readLog` without a place. When those hold less than a chat shows, which is
 * so with large pictures, it looks further back. `show` puts an entry into the items of a chat.
 */
const readEnd = async (log, show) => {
  for (let tail = TAIL; ; tail *= 2) {
    const read = await readLog(log, null, tail)
    const items = new Items()
    read.entries.forEach(entry => show(items, entry))
    if (items.list.length >= SHOWN || read.isAll || tail >= LONGEST) {
      return read
    }
  }
}

/** Show what an entry of the log says. */
const take = (items, entry) => {
  const { attachment } = entry
  if (attachment?.type === 'queued_command' && attachment.origin?.kind === 'human') {
    const { text, ...more } = sentIn(attachment.prompt)
    items.add('you', { text: typed(text), ...more }) // sent while Claude was working
  }
  if (entry.isSidechain || !entry.message) {
    return
  }
  if (entry.type === 'assistant') {
    items.assistant(entry.message)
  } else if (entry.type === 'user') {
    items.results(entry.message)
    const { text: all, ...more } = isHuman(entry) ? sentIn(entry.message.content) : { text: '' }
    const text = typed(all)
    if ((text || more.pictures) && !text.startsWith('[Request interrupted')) {
      items.add('you', { text, ...more })
    }
  }
}

/**
 * The last items of the session up to a time, the entries after it, and where the log ended. A tool that never
 * answered was stopped. `keep` is for the pictures in results.
 * @param {string} log
 * @param {number} [until]
 * @param {((picture: string) => string) | null} [keep]
 */
const openHistory = async (log, until = Infinity, keep = null) => {
  const isLater = ({ timestamp }) => Date.parse(timestamp) >= until
  const { entries, end } = await readEnd(log, (items, entry) => isLater(entry) || take(items, entry))
  const items = new Items(undefined, null, keep)
  const after = entries.findIndex(isLater)
  const later = after < 0 ? [] : entries.splice(after)
  for (const entry of entries) {
    take(items, entry)
  }
  const shown = items.list.slice(-SHOWN)
  return { items: shown.map(item => (item.state === 'running' ? { ...item, state: 'stopped' } : item)), later, end }
}

const readHistory = async (...log) => (await openHistory(...log)).items

module.exports = { openHistory, readEnd, readHistory, readLog, take, typed }
