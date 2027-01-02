// The projects that the owner added, each with the repositories in it, and how to add one.
import { useId, useState } from 'react'

import type { HubState, Project } from '../shared/types.ts'
import { age, inside, lastIn, outermost, projectNode } from './tree.ts'

const FEW = 8 // more repositories are folded away

type Add = (folder: string) => Promise<unknown>

/** Add a folder as a project: one of those with sessions, or any other. */
export const AddProject = ({
  suggested,
  add,
  isFirst = false,
}: {
  suggested: string[]
  add: Add
  isFirst?: boolean
}) => {
  const [isOpened, setOpened] = useState(false)
  const isOpen = isFirst || isOpened
  const addThis = (one: string) => {
    setOpened(true) // also when this is the first project, so that the next one can follow
    return add(one)
  }
  const [folder, setFolder] = useState('')
  const name = useId()
  return (
    <div className="add">
      {!isFirst && (
        <button type="button" aria-expanded={isOpen} onClick={() => setOpened(!isOpen)}>
          Add a project…
        </button>
      )}
      {isOpen && (
        <form
          onSubmit={event => {
            event.preventDefault()
            if (folder.trim()) {
              addThis(folder).then(
                () => setFolder(now => (now === folder ? '' : now)), // the next one can be there already
                () => {}, // the window says what is wrong, and the owner can correct it
              )
            }
          }}
        >
          <label htmlFor={name}>Its folder. Repositories up to five levels below are found.</label>
          <div className="line">
            <input
              id={name}
              type="text"
              placeholder="~/src/my-project"
              // biome-ignore lint/a11y/noAutofocus: the owner just asked for this field
              autoFocus={!isFirst}
              value={folder}
              onChange={event => setFolder(event.target.value)}
            />
            <button type="submit" className="primary">
              Add
            </button>
          </div>
          {suggested.length > 0 && <p className="hint">Folders with sessions of yours:</p>}
          {suggested.map(one => (
            <button
              key={one}
              type="button"
              className="row"
              aria-label={`Add ${one}`}
              title={one}
              onClick={() => addThis(one).catch(() => {})}
            >
              <span className="name">{one}</span>
              <span className="hint">+ add</span>
            </button>
          ))}
        </form>
      )}
    </div>
  )
}

type Props = {
  hub: HubState
  show: (shown: { project: string }) => void
  start: (action: 'new', body: object) => void
  add: Add
  remove: (project: string) => void
}

const One = ({ hub, project, show, start, remove }: Omit<Props, 'add'> & { project: Project }) => {
  const [isAll, setAll] = useState(false)
  const { name, folder, problem } = project
  const all = hub.projects ?? []
  const repositories = inside(all, project)
  const some = isAll ? repositories : repositories.slice(0, FEW)
  const last = lastIn(all, project)
  const { sign, about: work } = projectNode(hub, project)
  const about = (one: Project) =>
    one.sessions.length > 0 ? `${projectNode(hub, one).about}, used ${age(one.last)} ago` : 'no sessions yet'
  return (
    <section className="card" aria-label={name}>
      <div className="line">
        <button type="button" className="link" onClick={() => show({ project: folder })}>
          <strong>{name}</strong>
        </button>
        <span className="hint name" title={folder}>
          {folder}
        </span>
        <button type="button" onClick={() => start('new', { project: folder })}>
          New session
        </button>
        <button
          type="button"
          title="Take it out of the list. The folder and its sessions stay."
          onClick={() => remove(folder)}
        >
          Remove
        </button>
      </div>
      {problem && <p className="error">{problem}</p>}
      <p className="hint">
        {repositories.length > 0 &&
          `${repositories.length} ${repositories.length === 1 ? 'repository' : 'repositories'} · `}
        {sign === 'working' && `${work} · `}
        {last > 0 ? `used ${age(last)} ago` : 'no sessions yet'}
      </p>
      {some.map(one => (
        <div key={one.folder} className="line">
          <button type="button" className="row" title={one.folder} onClick={() => show({ project: one.folder })}>
            <span className="name">{one.name}</span>
            <span className="hint">{about(one)}</span>
          </button>
          <button
            type="button"
            aria-label={`New session in ${one.name}`}
            title="New session"
            onClick={() => start('new', { project: one.folder })}
          >
            +
          </button>
        </div>
      ))}
      {repositories.length > some.length && (
        <button type="button" className="link" onClick={() => setAll(true)}>
          {repositories.length - some.length} more
        </button>
      )}
    </section>
  )
}

export const Projects = ({ hub, add, ...rest }: Props) => {
  const projects = outermost(hub.projects ?? [])
  const hasNone = hub.projects !== null && projects.length === 0
  return (
    <section aria-label="Projects">
      <h2>Projects</h2>
      {!hub.projects && <p className="hint">Reading the projects…</p>}
      {projects.map(project => (
        <One key={project.folder} {...{ hub, project, ...rest }} />
      ))}
      {hasNone && (
        <p>
          Add the folder that holds your work. Each repository in it gets a place of its own, and your sessions are
          sorted into them.
        </p>
      )}
      {hub.projects && <AddProject suggested={hub.suggested} add={add} isFirst={hasNone} />}
    </section>
  )
}
