// The text of an answer. It is built from plain text and never from HTML, so nothing in an answer can
// become part of the page.
import '../../extension/media/markdown.js'
import { createElement, createContext, memo, type ReactNode, useContext } from 'react'

import { LoadPicture, Picture } from './Picture.tsx'

type Node = string | { tag: string; href?: string; isPicture?: boolean; start?: number; children: Node[] }
declare global {
  var parseMarkdown: (text: string) => Node[]
}

/** Opens a file that an answer names. */
export const OpenFile = createContext<(href: string) => void>(() => {})

type Files = { open: (href: string) => void; load: (href: string) => Promise<string>; children: ReactNode }
/** Around everything in which a text can name files of this computer: how to open one, and how to get a picture. */
export const WithFiles = ({ open, load, children }: Files) => (
  <OpenFile value={open}>
    <LoadPicture value={load}>{children}</LoadPicture>
  </OpenFile>
)

const isElsewhere = (href: string) => /^https?:\/\//i.test(href)

const Link = ({ href, children }: { href: string; children: ReactNode }) => {
  const open = useContext(OpenFile)
  return isElsewhere(href) ? (
    <a href={href} target="_blank" rel="noopener noreferrer" title={href}>
      {children}
    </a>
  ) : (
    <button type="button" className="link" title={href} onClick={() => open(href)}>
      {children}
    </button>
  )
}

const draw = (node: Node, key: number): ReactNode => {
  if (typeof node === 'string') {
    return node
  }
  const children = node.children.map(draw)
  if (node.isPicture && node.href && !isElsewhere(node.href)) {
    return <Picture key={key} from={node.href} name={String(node.children[0])} />
  }
  if (node.tag === 'a') {
    return (
      <Link key={key} href={node.href ?? ''}>
        {children}
      </Link>
    )
  }
  const start = (node.start ?? 1) > 1 ? { start: node.start } : {}
  return createElement(node.tag, { key, ...start }, ...(children.length > 0 ? [children] : []))
}

export const Markdown = memo(({ text }: { text: string }) => (
  <div className="markdown">{parseMarkdown(text).map(draw)}</div>
))
