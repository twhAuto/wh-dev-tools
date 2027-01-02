// The middle when a project is open: its sessions with all that they started, as one tree.
import type { HubState } from '../shared/types.ts'
import { Head } from './Head.tsx'
import { type Node, projectNode } from './tree.ts'
import { Tree } from './Tree.tsx'

type Props = {
  hub: HubState
  folder: string
  open: (node: Node) => void
  start: (action: 'new', body: object) => void
}

export const ProjectPage = ({ hub, folder, open, start }: Props) => {
  const project = hub.projects?.find(one => one.folder === folder)
  if (!project) {
    return (
      <main>
        <Head />
        <p className="empty">{hub.projects ? 'This project is no longer in the list.' : 'One moment…'}</p>
      </main>
    )
  }
  return (
    <main className="overview hub">
      <Head>
        <h1>{project.name}</h1>
        <span className="hint">{folder}</span>
        <span className="space" />
        <button type="button" className="primary" onClick={() => start('new', { project: folder })}>
          New session
        </button>
      </Head>
      <div className="log">
        <Tree nodes={[projectNode(hub, project)]} shown={null} open={open} />
      </div>
    </main>
  )
}
