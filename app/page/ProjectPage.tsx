// The middle when a project is open: its sessions with all that they started, as one tree, and what is open
// in it: pull requests and tickets. Or its files.
import type { HubState, Service } from '../shared/types.ts'
import type { Shown } from './api.ts'
import { FilesOf } from './Files.tsx'
import { Head } from './Head.tsx'
import { Pulls } from './Pulls.tsx'
import { Tickets } from './Tickets.tsx'
import { type Node, projectNode } from './tree.ts'
import { Tree } from './Tree.tsx'

type Props = {
  hub: HubState
  folder: string
  /** The open file, nothing when none is open, or undefined when the files are not shown. */
  file?: string
  show: (shown: Shown) => void
  open: (node: Node) => void
  start: (action: 'new', body: object) => void
  showTools: () => void
  act: (doing: Promise<unknown>) => void
}

export const ProjectPage = ({ hub, folder, file, show, open, start, showTools, act }: Props) => {
  const project = hub.projects?.find(one => one.folder === folder)
  if (!project) {
    return (
      <main>
        <Head />
        <p className="empty">{hub.projects ? 'This project is no longer in the list.' : 'One moment…'}</p>
      </main>
    )
  }
  // A service that was set up since is asked at once.
  const keyFor = (service: Service) => {
    const { version, isSignedIn } = hub.tools.find(({ id }) => id === service) ?? {}
    return `${folder} ${Boolean(version)} ${isSignedIn}`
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
      <div className="views" role="tablist" aria-label="What is shown of the project">
        <button
          type="button"
          role="tab"
          aria-selected={file === undefined}
          onClick={() => show({ project: folder })}
        >
          Sessions
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={file !== undefined}
          onClick={() => file === undefined && show({ project: folder, file: '' })}
        >
          Files
        </button>
      </div>
      {file === undefined ? (
        <div className="log project">
          <Tree nodes={[projectNode(hub, project)]} shown={null} open={open} />
          <div>
            <Pulls key={keyFor('github')} project={folder} showTools={showTools} />
            <Tickets key={`tickets ${keyFor('notion')}`} project={folder} showTools={showTools} act={act} />
          </div>
        </div>
      ) : (
        <FilesOf key={folder} project={folder} file={file} show={show} act={act} />
      )}
    </main>
  )
}
