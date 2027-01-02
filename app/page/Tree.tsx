// The tree of agents. Each one stands below the one that started it, and opens with a click.
import { useState } from 'react'

import type { Shown } from './api.ts'
import { Mark } from './Mark.tsx'
import { type Node, isBusy, isSame, pathTo } from './tree.ts'

const FEW = 5 // more that are done are folded away
const SIGNS = { done: '✓', failed: '✗', stopped: '–', next: '·' }

type Props = {
  nodes: Node[]
  shown: Shown | null
  open: (node: Node) => void
  /** How many to show, besides those at work and what is open. */
  few?: number
  isTop?: boolean
}

const Agent = ({ node, shown, open }: { node: Node } & Pick<Props, 'shown' | 'open'>) => {
  const { name, layer, agent, isOurs, sign, about, reason, shown: own, log } = node
  const text = (
    <>
      <span className="name">
        {sign in SIGNS ? (
          <span className={`sign ${sign}`}>{SIGNS[sign as keyof typeof SIGNS]}</span>
        ) : (
          <span className={`dot ${sign}`} />
        )}
        <span>{name}</span>
      </span>
      <span className="about">
        {agent && agent !== 'hub' && <Mark of={agent} />}
        {[layer !== 'Agent Hub' && layer, about].filter(Boolean).join(' · ')}
      </span>
    </>
  )
  const title = [name, reason].filter(Boolean).join('\n')
  const look = `agent ${isOurs ? 'hub' : (agent ?? 'task')}`
  return own || log ? (
    <button type="button" className={look} title={title} aria-current={isSame(own, shown)} onClick={() => open(node)}>
      {text}
    </button>
  ) : (
    <div className={look} title={title}>
      {text}
    </div>
  )
}

export const Tree = ({ nodes, shown, open, few = FEW, isTop = true }: Props) => {
  const [isAll, setAll] = useState(false)
  const isNeeded = (node: Node) => isBusy(node) || (shown !== null && pathTo(node, shown).length > 0)
  const some = nodes.filter((node, place) => isAll || place < few || isNeeded(node))
  const more = nodes.length - some.length
  return (
    <ul className="tree">
      {some.map(node => (
        <li key={node.key}>
          <Agent node={node} shown={shown} open={open} />
          {node.inside.length > 0 && (
            <Tree nodes={node.inside} shown={shown} open={open} few={isTop || isBusy(node) ? FEW : 0} isTop={false} />
          )}
        </li>
      ))}
      {more > 0 && (
        <li>
          <button type="button" className="link" onClick={() => setAll(true)}>
            {more} {some.length > 0 ? 'more' : 'not at work'}
          </button>
        </li>
      )}
    </ul>
  )
}
