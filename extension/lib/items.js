'use strict'
// What a chat shows, made from the messages of Claude Code. The live chat and the log of an earlier
// session hold the same kind of messages, so both go through here.

const LONG = 20_000 // characters of a result that the page gets; the whole result stays with Claude

const cut = text => (text.length > LONG ? `${text.slice(0, LONG)}\n… ${text.length - LONG} more characters` : text)

/** The text in the content of a message or tool result, which can be a string or a list of blocks. */
const textOf = content =>
  typeof content === 'string'
    ? content
    : (content ?? []).map(block => (block.type === 'text' ? block.text : `[${block.type}]`)).join('\n')

/** One line that says what a tool call does. */
const describe = (tool, input = {}) => {
  const what =
    input.description ?? input.file_path ?? input.notebook_path ?? input.command ?? input.pattern ??
    input.url ?? input.query ?? input.skill ?? input.path ?? ''
  return String(what).split('\n')[0].slice(0, 200)
}

/** The name of a tool as a person would say it: mcp__notion__search is "notion: search". */
const nameOf = tool => tool.replace(/^mcp__(.+?)__(.+)$/, '$1: $2')

/** The items of a chat in order. `changed` is called with each item that is new or different. */
class Items {
  constructor(changed = () => {}) {
    this.list = []
    this.changed = changed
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
    return this.put({ id: `${kind}-${this.list.length}`, kind, ...fields })
  }

  /** A finished message of Claude. Its text takes the place of what was streamed before. */
  assistant(message) {
    for (const [index, block] of (message.content ?? []).entries()) {
      if (block.type === 'text' && block.text.trim()) {
        const streamed = this.list.findLast(item => item.kind === 'text' && item.isLive && item.message === message.id)
        this.put({ id: streamed?.id ?? `${message.id}-${index}-${this.list.length}`, kind: 'text', text: block.text })
      }
      if (block.type === 'tool_use') {
        const { id, name, input } = block
        this.put({ id, kind: 'tool', tool: nameOf(name), about: describe(name, input), input, state: 'running' })
      }
    }
  }

  /** The results of tools, which come back as a message of the user. */
  results(message) {
    for (const block of Array.isArray(message.content) ? message.content : []) {
      const item = block.type === 'tool_result' && this.get(block.tool_use_id)
      if (item) {
        this.put({ ...item, state: block.is_error ? 'failed' : 'done', result: cut(textOf(block.content)) })
      }
    }
  }
}

module.exports = { Items, describe, nameOf, textOf }
