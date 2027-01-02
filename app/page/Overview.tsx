// The middle when no session is open: everything that Agent Hub leads, as one tree.
import type { HubState } from '../shared/types.ts'
import { Head } from './Head.tsx'
import { Mark, PROVIDERS } from './Mark.tsx'
import { type Node, hubNode, ownRows, runNode } from './tree.ts'
import { Tree } from './Tree.tsx'

export const Overview = ({ hub, open }: { hub: HubState; open: (node: Node) => void }) => {
  const shown = new Set(ownRows(hub).map(({ id }) => id))
  // The session can have left the list, for example an assistant after a new one took its place.
  const others = hub.runs.filter(({ session }) => !session || (hub.projects && !shown.has(session)))
  return (
    <main className="overview hub">
      <Head>
        <h1>Overview</h1>
        <span className="hint">Each agent stands below the one that started it.</span>
        <span className="space" />
        {PROVIDERS.map(one => (
          <Mark key={one} of={one} />
        ))}
      </Head>
      <div className="log">
        <Tree nodes={[hubNode(hub)]} shown={null} open={open} />
        <p className="hint">Pick a session, or start one with + beside a project.</p>
        {others.length > 0 && (
          <section>
            <h2>Split tasks from outside these sessions</h2>
            <Tree nodes={others.map(runNode)} shown={null} open={open} />
          </section>
        )}
      </div>
    </main>
  )
}
