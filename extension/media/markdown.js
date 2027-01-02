'use strict'
// Turns the Markdown of an answer into a tree of plain objects, { tag, children, href }. The page builds
// its elements from that tree and never from HTML, so nothing in an answer can become part of the page.
// A picture is a link with `isPicture`.
;(root => {
  const INLINE =
    /(`+)([\s\S]*?[^`])\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|(!?)\[([^\]\n]+)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)|(https?:\/\/[^\s<>()\]]*[^\s<>()\].,:;!?'"])|(?<![\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])/g

  const inline = text => {
    const parts = []
    let end = 0
    for (const match of text.matchAll(INLINE)) {
      const [all, , code, bold, sign, label, href, url, italic] = match
      if (match.index > end) {
        parts.push(text.slice(end, match.index))
      }
      end = match.index + all.length
      if (code !== undefined) {
        parts.push({ tag: 'code', children: [code.replace(/^ (.*) $/, '$1')] })
      } else if (bold !== undefined) {
        parts.push({ tag: 'strong', children: inline(bold) })
      } else if (label !== undefined) {
        parts.push(sign ? { tag: 'a', href, isPicture: true, children: [label] } : { tag: 'a', href, children: inline(label) })
      } else if (url !== undefined) {
        parts.push({ tag: 'a', href: url, children: [url] })
      } else {
        parts.push({ tag: 'em', children: inline(italic) })
      }
    }
    if (end < text.length) {
      parts.push(text.slice(end))
    }
    return parts
  }

  const cells = line =>
    line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'))
  const row = (tag, line) => ({ tag: 'tr', children: cells(line).map(cell => ({ tag, children: inline(cell) })) })

  const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
  const starts = (line, next) =>
    /^\s*(```|~~~)/.test(line) || /^#{1,6}\s/.test(line) || LIST.test(line) || /^\s*>/.test(line) ||
    /^\s*([-*_])(\s*\1){2,}\s*$/.test(line) || isTable(line, next)
  const isTable = (line, next = '') => line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(next) && next.includes('-')

  const parse = text => {
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    const blocks = []
    let at = 0
    const take = test => {
      const taken = []
      while (at < lines.length && test(lines[at], lines[at + 1])) {
        taken.push(lines[at++])
      }
      return taken
    }
    while (at < lines.length) {
      const line = lines[at]
      const fence = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/.exec(line)
      const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line)
      const item = LIST.exec(line)
      if (!line.trim()) {
        at++
      } else if (fence) {
        at++
        const code = take(one => !(one.trim().startsWith(fence[2]) && !one.trim().replace(/[`~]/g, '')))
        at++ // the closing fence, which is still missing while the answer is being written
        const indent = new RegExp(`^ {0,${fence[1].length}}`)
        blocks.push({ tag: 'pre', language: fence[3], children: [{ tag: 'code', children: [code.map(one => one.replace(indent, '')).join('\n')] }] })
      } else if (heading) {
        at++
        blocks.push({ tag: `h${heading[1].length}`, children: inline(heading[2]) })
      } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        at++
        blocks.push({ tag: 'hr', children: [] })
      } else if (isTable(line, lines[at + 1])) {
        at += 2
        const body = take(one => one.includes('|') && one.trim())
        blocks.push({ tag: 'table', children: [{ tag: 'thead', children: [row('th', line)] }, { tag: 'tbody', children: body.map(one => row('td', one)) }] })
      } else if (/^\s*>/.test(line)) {
        const quoted = take(one => /^\s*>/.test(one)).map(one => one.replace(/^\s*> ?/, ''))
        blocks.push({ tag: 'blockquote', children: parse(quoted.join('\n')) })
      } else if (item) {
        blocks.push(list(item))
      } else {
        const first = lines[at++]
        const rest = take((one, next) => one.trim() && !starts(one, next))
        blocks.push({ tag: 'p', children: inline([first, ...rest].join('\n')) })
      }
    }
    return blocks

    function list([, indent, mark]) {
      const isNumbered = /\d/.test(mark)
      const items = []
      while (at < lines.length) {
        const found = LIST.exec(lines[at])
        if (!found || found[1].length !== indent.length || /\d/.test(found[2]) !== isNumbered) {
          break
        }
        at++
        // What is indented below an item belongs to it, also after an empty line.
        const inside = take((one, next) =>
          one.trim() ? /^\s*/.exec(one)[0].length > indent.length || !starts(one, next) && lines[at - 1].trim()
            : next !== undefined && /^\s*/.exec(next)[0].length > indent.length && next.trim())
        const depth = Math.min(...inside.filter(one => /^\s+\S/.test(one)).map(one => /^\s*/.exec(one)[0].length))
        const content = parse([found[3], ...inside.map(one => one.slice(Math.min(Number.isFinite(depth) ? depth : 0, /^\s*/.exec(one)[0].length)))].join('\n'))
        items.push({ tag: 'li', children: content[0]?.tag === 'p' ? [...content[0].children, ...content.slice(1)] : content })
        if (!lines[at]?.trim() && LIST.exec(lines[at + 1] ?? '')?.[1].length === indent.length) {
          at++ // an empty line between two items
        }
      }
      return { tag: isNumbered ? 'ol' : 'ul', start: isNumbered ? Number.parseInt(mark, 10) : undefined, children: items }
    }
  }

  root.parseMarkdown = parse
  if (typeof module !== 'undefined') {
    module.exports = { parse }
  }
})(globalThis)
