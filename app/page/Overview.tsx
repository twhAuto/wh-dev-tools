// The middle when no session is open: everything that Agent Hub leads, as one tree.
import type { HubState } from '../shared/types.ts'
import type { Shown } from './api.ts'
import { Mark, PROVIDERS } from './Mark.tsx'
import { hubNode, runNode } from './tree.ts'
import { Tree } from './Tree.tsx'

export const Overview = ({ hub, show }: { hub: HubState; show: (shown: Shown) => void }) => {
  const others = hub.runs.filter(({ session }) => !session)
  return (
    <main className="overview hub">
      <header>
        <h1>Overview</h1>
        <span className="hint">Each agent stands below the one that started it.</span>
        <span className="space" />
        {PROVIDERS.map(one => (
          <Mark key={one} of={one} />
        ))}
      </header>
      <div className="log">
        <Tree nodes={[hubNode(hub)]} shown={null} show={show} />
        <p className="hint">Pick a session, or start one with + beside a project.</p>
        {others.length > 0 && (
          <section>
            <h2>Split tasks from outside these sessions</h2>
            <Tree nodes={others.map(runNode)} shown={null} show={show} />
          </section>
        )}
      </div>
    </main>
  )
}
