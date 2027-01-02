'use strict'
// What a chat shows, made from the messages of an agent. The live chat, the log of an earlier session
// and the log of a worker hold the same kind of messages, so all go through here.

const { randomUUID } = require('node:crypto')

const LONG = 20_000 // characters of a result that the page gets; the whole result stays with Claude

const cut = text => (text.length > LONG ? `${text.slice(0, LONG)}\n… ${text.length - LONG} more characters` : text)

/** The text in the content of a message or tool result, which can be a string or a list of blocks. */
const textOf = content =>
  typeof content === 'string'
    ? content
    : (content ?? []).map(block => (block.type === 'text' ? block.text : `[${block.type}]`)).join('\n')

/** A picture as an address that a page can show. Claude Code names its parts in another way than the other programs. */
const pictureIn = ({ type, source, mimeType = source?.media_type, data = source?.data }) =>
  type === 'image' && data ? [`data:${mimeType};base64,${data}`] : []

/** What a message or a tool result holds: the words, and the pictures as addresses. */
const sentIn = content => {
  const blocks = typeof content === 'string' ? [] : (content ?? [])
  const pictures = blocks.flatMap(pictureIn)
  const text = textOf(typeof content === 'string' ? content : blocks.filter(({ type }) => type !== 'image'))
  return { text, ...(pictures.length > 0 && { pictures }) }
}

/**
 * What a tool answered. `keep` puts a picture away and returns the name under which the page finds it. Without
 * it, a word stands for each picture.
 */
const answerIn = (content, keep) => {
  const { text, pictures } = keep ? sentIn(content) : { text: textOf(content) }
  return { result: cut(text), ...(pictures && { pictures: pictures.map(keep) }) }
}

/** One line that says what a tool call does. */
const describe = (tool, input = {}) => {
  const what =
    input.description ?? input.file_path ?? input.notebook_path ?? input.command ?? input.pattern ??
    input.url ?? input.query ?? input.skill ?? input.path ?? ''
  return String(what).split('\n')[0].slice(0, 200)
}

/** The name of a tool as a person would say it: mcp__notion__search is "notion: search". */
const nameOf = tool => tool.replace(/^mcp__(.+?)__(.+)$/, '$1: $2')

/** The command that Codex ran, without the shell that it starts for it. */
const withoutShell = command => /^\S*sh -l?c (['"])([\s\S]*)\1$/.exec(command)?.[2] ?? command

/** Why Claude ended without an answer, or null when it has one. */
const whyFailed = ({ is_error: isError, subtype, result, errors = [] }) =>
  isError || subtype !== 'success' ? result || errors.join('\n') || subtype : null

/**
 * The items of a chat in order. `changed` is called with each item that is new or different. In the line
 * that says what a tool does, files in `folder` have short names. `keep` is for the pictures in results.
 */
class Items {
  constructor(changed = () => {}, folder = null, keep = null) {
    this.list = []
    this.changed = changed
    this.keep = keep
    this.short = text => (folder ? text.replaceAll(`${folder}/`, '') : text)
  }

  get(id) {
    return this.list.find(item => item.id === id)
  }

  put(item) {
    const index = this.list.findIndex(one => one.id === item.id)
    if (index < 0) {
      this.list.push(item)
    } else {
      this.list[index] = item
    }
    this.changed(item)
    return item
  }

  add(kind, fields) {
    return this.put({ id: randomUUID(), kind, ...fields })
  }

  /** A finished message of Claude. Its text takes the place of what was streamed before. */
  assistant(message) {
    for (const block of message.content ?? []) {
      if (block.type === 'text' && block.text.trim()) {
        const streamed = this.list.findLast(item => item.kind === 'text' && item.isLive && item.message === message.id)
        this.put({ id: streamed?.id ?? randomUUID(), kind: 'text', text: block.text })
      }
      if (block.type === 'tool_use') {
        const { id, name, input } = block
        this.put({ id, kind: 'tool', tool: nameOf(name), about: this.short(describe(name, input)), input, state: 'running' })
      }
    }
  }

  /** The results of tools, which come back as a message of the user. */
  results(message) {
    for (const block of Array.isArray(message.content) ? message.content : []) {
      const item = block.type === 'tool_result' && this.get(block.tool_use_id)
      if (item) {
        this.put({ ...item, state: block.is_error ? 'failed' : 'done', ...answerIn(block.content, this.keep) })
      }
    }
  }

  /** An event of `codex exec`. A step comes when it starts and again, with its result, when it is done. */
  codex({ type, item, error, message }) {
    if (type === 'error' || type === 'turn.failed') {
      this.add('note', { isError: true, text: error?.message ?? message ?? 'Codex ended before it was done.' })
    }
    if (!item) {
      return
    }
    const { id, type: kind, text, tool, status, aggregated_output: output, result: answer, ...input } = item
    if (kind === 'agent_message') {
      this.put({ id, kind: 'text', text })
    } else if (kind === 'error') {
      this.put({ id, kind: 'note', isError: true, text: item.message })
    } else if (kind !== 'reasoning' && tool !== 'exec') { // "exec" only holds other steps, which come on their own
      const { command, changes, exit_code: code, ...rest } = input
      const hasFailed = Boolean(code || item.error || ['failed', 'declined'].includes(status))
      this.put({
        id, kind: 'tool', tool: command === undefined ? (tool ?? kind).replaceAll('_', ' ') : 'Bash',
        about: this.short(changes?.map(change => change.path).join(', ')
          ?? describe(tool, command === undefined ? rest : { command: withoutShell(command) })),
        input: command === undefined ? { ...rest, ...(changes && { changes }) } : { command },
        state: type !== 'item.completed' ? 'running' : hasFailed ? 'failed' : 'done',
        ...(output ? { result: cut(output) } : answer?.content && answerIn(answer.content, this.keep)),
      })
    }
  }

  /** Nothing goes on any more. What had no result yet was stopped. */
  stop() {
    for (const item of this.list.filter(one => one.isOpen || one.state === 'running')) {
      this.put({ ...item, isOpen: false, ...(item.state && { state: 'stopped' }) })
    }
  }
}

module.exports = { Items, answerIn, cut, describe, nameOf, pictureIn, sentIn, textOf, whyFailed, withoutShell }
