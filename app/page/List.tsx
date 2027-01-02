// The left side: the assistant, the projects with their sessions, and what is left of the limits.
import { useState } from 'react'

import type { HubState, Project, Row } from '../shared/types.ts'
import type { Shown } from './api.ts'
import { Limit } from './Limit.tsx'
import { Mark } from './Mark.tsx'
import { age, atWork, hubNode, inside, lastIn, outermost, sessionNode } from './tree.ts'

/** Where a session was started. Those of Agent Hub come first. */
export const KINDS = { hub: 'Agent Hub', claude: 'Claude Code', codex: 'Codex' }
const STATES = {
  working: 'at work',
  background: 'at work',
  waiting: 'needs your answer',
  idle: 'open',
}

const Session = ({ row, more, isShown, open }: { row: Row; more: number; isShown: boolean; open: () => void }) => {
  const name = row.name ?? 'New session'
  const about = row.is && row.is !== 'idle' ? STATES[row.is] : row.isInUse ? 'in use elsewhere' : age(row.last)
  return (
    <button
      type="button"
      className="row"
      aria-current={isShown}
      onClick={open}
      title={`${name}\n${row.folder}${row.log ? `\nIn the terminal: ${row.from === 'codex' ? 'codex resume' : 'claude --resume'} ${row.log}` : ''}${more ? `\nAgents at work for it: ${more}` : ''}`}
    >
      <span className={`dot ${row.is ?? ''} ${row.hasNews ? 'news' : ''}`} />
      <span className="name">{name}</span>
      <span className="hint">
        {row.hasNews && row.is !== 'waiting' && 'new, '}
        {about}
        {more > 0 && ` +${more}`}
      </span>
    </button>
  )
}

/** Start in a folder that is not in the list. */
const Other = ({ start }: { start: Props['start'] }) => {
  const [folder, setFolder] = useState<string | null>(null)
  if (folder === null) {
    return (
      <button type="button" className="row" onClick={() => setFolder('')}>
        <span className="name hint">Another folder…</span>
      </button>
    )
  }
  return (
    <input
      type="text"
      aria-label="Folder"
      placeholder="~/src/my-project, then Enter"
      // biome-ignore lint/a11y/noAutofocus: the owner just asked for this field
      autoFocus
      value={folder}
      onChange={event => setFolder(event.target.value)}
      onBlur={() => folder || setFolder(null)}
      onKeyDown={event => {
        if (event.key === 'Enter' && folder.trim()) {
          start('new', { project: folder })
          setFolder(null)
        }
      }}
    />
  )
}

type Props = {
  hub: HubState
  shown: Shown | null
  show: (shown: Shown | null) => void
  /** Null when there is nothing to go back to. */
  back: (() => void) | null
  start: (action: 'new' | 'open' | 'assistant', body?: object) => void
  look: () => void
  showTools: () => void
}

export const List = ({ hub, shown, show, back, start, look, showTools }: Props) => {
  const run = shown && 'run' in shown ? hub.runs.find(({ name }) => name === shown.run) : null
  const open = shown && 'session' in shown ? shown.session : run?.session
  const isShown = (row: Row) => row.id !== null && open === row.id
  const moreOf = (row: Row) => (row.id ? atWork(sessionNode(hub, row)) : 0)
  const updates = hub.tools.filter(({ next }) => next).length
  const used = hub.usage.filter(one => one.used >= 1)
  const projects = hub.projects ?? []
  const within = (project: Project) => inside(projects, project)
  const isHere = ({ folder }: Project) => shown !== null && 'project' in shown && shown.project === folder
  const isOpen = (project: Project): boolean =>
    isHere(project) ||
    project.sessions.some(row => isShown(row) || (row.is && row.is !== 'idle')) ||
    within(project).some(isOpen)
  const group = (project: Project) => (
    <details key={project.folder} open={isOpen(project)}>
      <summary title={project.folder} aria-current={isHere(project)}>
        <button
          type="button"
          className="name"
          onClick={event => {
            event.preventDefault() // which would fold its sessions, as the rest of the line does
            show({ project: project.folder })
          }}
        >
          {project.name}
        </button>
        <span className="hint">{age(lastIn(projects, project))}</span>
        <button
          type="button"
          aria-label={`New session in ${project.name}`}
          title="New session"
          onClick={event => {
            event.preventDefault()
            start('new', { project: project.folder })
          }}
        >
          +
        </button>
      </summary>
      {Object.entries(KINDS).map(([kind, name]) => {
        const rows = project.sessions.filter(({ from }) => (from ?? 'hub') === kind)
        return (
          rows.length > 0 && (
            <section key={kind} aria-label={`${name} sessions in ${project.name}`}>
              <h3>
                <Mark of={kind as keyof typeof KINDS} name={name} />
              </h3>
              {rows.map(row => (
                <Session
                  key={row.id ?? row.log}
                  row={row}
                  more={moreOf(row)}
                  isShown={isShown(row)}
                  open={() =>
                    row.id ? show({ session: row.id }) : start('open', { project: project.folder, log: row.log })
                  }
                />
              ))}
            </section>
          )
        )
      })}
      {project.sessions.length === 0 && <p className="hint">No sessions yet.</p>}
      {within(project).map(group)}
    </details>
  )
  return (
    <nav aria-label="Projects and sessions">
      <div className="top">
        <button
          type="button"
          title="Back (also with the back button of the mouse, or Alt+←)"
          aria-label="Back"
          disabled={!back}
          onClick={() => back?.()}
        >
          ←
        </button>
        <strong>Agent Hub</strong>
        <button type="button" title="Look again" aria-label="Look again" onClick={look}>
          ↻
        </button>
      </div>
      <button type="button" className="row" aria-current={shown === null} onClick={() => show(null)}>
        <span className="name">Overview</span>
        <span className="hint">{hubNode(hub).about}</span>
      </button>
      <div className="lead">
        {hub.assistant ? (
          <Session
            row={hub.assistant}
            more={moreOf(hub.assistant)}
            isShown={isShown(hub.assistant)}
            open={() => start('assistant')}
          />
        ) : (
          <button type="button" className="row" onClick={() => start('assistant')}>
            <span className="dot" />
            <span className="name">Assistant</span>
            <span className="hint">all projects</span>
          </button>
        )}
        {hub.assistant && (
          <button
            type="button"
            title="New assistant session"
            aria-label="New assistant session"
            onClick={() => start('assistant', { isNew: true })}
          >
            +
          </button>
        )}
      </div>
      <div className="projects">
        {hub.problem && <p className="error">The projects could not be read: {hub.problem}</p>}
        {!hub.projects && !hub.problem && <p className="hint">Reading the projects…</p>}
        {outermost(projects).map(group)}
        {hub.projects && <Other start={start} />}
      </div>
      <div className="limits">
        {[...new Set(used.map(({ agent }) => agent))].map(name => (
          <div key={name}>
            <strong>
              <Mark of={hub.tools.find(tool => tool.name === name)?.id ?? 'hub'} name={name} />
            </strong>
            {used
              .filter(({ agent }) => agent === name)
              .map(one => (
                <Limit key={one.limit} usage={one} isShort />
              ))}
          </div>
        ))}
        <button type="button" onClick={showTools}>
          Agents and limits{updates > 0 && ` (${updates} to do)`}
        </button>
      </div>
    </nav>
  )
}
