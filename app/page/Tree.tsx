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
  show: (shown: Shown) => void
  /** How many to show, besides those at work and what is open. */
  few?: number
  isTop?: boolean
}

const Agent = ({ node, shown, show }: { node: Node } & Pick<Props, 'shown' | 'show'>) => {
  const { name, layer, agent, sign, about, reason, shown: own } = node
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
  const look = `agent ${agent ?? 'task'}`
  return own ? (
    <button type="button" className={look} title={title} aria-current={isSame(own, shown)} onClick={() => show(own)}>
      {text}
    </button>
  ) : (
    <div className={look} title={title}>
      {text}
    </div>
  )
}

export const Tree = ({ nodes, shown, show, few = FEW, isTop = true }: Props) => {
  const [isAll, setAll] = useState(false)
  const isNeeded = (node: Node) => isBusy(node) || (shown !== null && pathTo(node, shown).length > 0)
  const some = nodes.filter((node, place) => isAll || place < few || isNeeded(node))
  const more = nodes.length - some.length
  return (
    <ul className="tree">
      {some.map(node => (
        <li key={node.key}>
          <Agent node={node} shown={shown} show={show} />
          {node.inside.length > 0 && (
            <Tree nodes={node.inside} shown={shown} show={show} few={isTop || isBusy(node) ? FEW : 0} isTop={false} />
          )}
        </li>
      ))}
      {more > 0 && (
        <li>
          <button type="button" className="link" onClick={() => setAll(true)}>
            {more} {some.length > 0 ? 'more' : 'agents that are done'}
          </button>
        </li>
      )}
    </ul>
  )
}
