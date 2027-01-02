// The main page: the projects, and everything that Agent Hub leads, as one tree.
import type { HubState } from '../shared/types.ts'
import { Head } from './Head.tsx'
import { Mark, PROVIDERS } from './Mark.tsx'
import { Projects } from './Projects.tsx'
import { type Node, hubNode, outsideNodes, ownRows, runNode } from './tree.ts'
import { Tree } from './Tree.tsx'

type Props = Omit<Parameters<typeof Projects>[0], 'hub'> & { hub: HubState; open: (node: Node) => void }

export const Overview = ({ hub, open, ...rest }: Props) => {
  const shown = new Set(ownRows(hub).map(({ id }) => id))
  // The session can have left the list, for example an assistant after a new one took its place.
  const others = hub.runs.filter(({ session }) => !session || (hub.projects && !shown.has(session)))
  return (
    <main className="overview hub">
      <Head>
        <h1>Overview</h1>
      </Head>
      <div className="log">
        <Projects hub={hub} {...rest} />
        <section>
          <h2>Who works for whom</h2>
          <p className="hint marks">
            Each agent stands below the one that started it.
            {PROVIDERS.map(one => (
              <Mark key={one} of={one} />
            ))}
          </p>
          <Tree nodes={[hubNode(hub), ...outsideNodes(hub)]} shown={null} open={open} />
        </section>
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
