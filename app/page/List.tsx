// The left side: the assistant, the projects with their sessions, and what is left of the limits.
import type { HubState, Project, Row } from '../shared/types.ts'
import type { Shown } from './api.ts'
import { Limit } from './Limit.tsx'
import { Mark, isAgent } from './Mark.tsx'
import { AddProject } from './Projects.tsx'
import { age, atWork, doesElsewhere, inside, lastIn, nameIn, outermost, sessionNode, workOf } from './tree.ts'

/** Where a session was started. Those of Agent Hub come first. */
export const KINDS = { hub: 'Agent Hub', claude: 'Claude Code', codex: 'Codex' }
const STATES = {
  working: 'at work',
  background: 'at work',
  waiting: 'needs your answer',
  idle: 'open',
}

type OfSession = { row: Row; more: number; isShown: boolean; hasFolder?: boolean; open: () => void }

const Session = ({ row, more, isShown, hasFolder = false, open }: OfSession) => {
  const name = row.name ?? 'New session'
  const does = row.is && row.is !== 'idle' ? row.is : row.elsewhere
  const about = does ? STATES[does] : age(row.last)
  return (
    <button
      type="button"
      className="row"
      aria-current={isShown}
      onClick={open}
      title={`${name}\n${row.folder}${row.log ? `\nIn the terminal: ${row.from === 'codex' ? 'codex resume' : 'claude --resume'} ${row.log}` : ''}${more ? `\nAgents at work for it: ${more}` : ''}${row.elsewhere ? `\nNow ${doesElsewhere(row)}` : ''}`}
    >
      <span className={`dot ${does ?? row.is ?? ''} ${row.hasNews ? 'news' : ''}`} />
      <span className="name">{name}</span>
      <span className="hint">
        {row.hasNews && row.is !== 'waiting' && 'new, '}
        {about}
        {hasFolder && `, ${nameIn(row.folder)}`}
        {more > 0 && ` +${more}`}
      </span>
    </button>
  )
}

type Props = {
  hub: HubState
  shown: Shown | null
  show: (shown: Shown | null) => void
  start: (action: 'new' | 'open' | 'assistant', body?: object) => void
  add: (folder: string) => Promise<unknown>
  look: () => void
  showTools: () => void
}

export const List = ({ hub, shown, show, start, add, look, showTools }: Props) => {
  const run = shown && 'run' in shown ? hub.runs.find(({ name }) => name === shown.run) : null
  const open = shown && 'session' in shown ? shown.session : run?.session
  const isShown = (row: Row) => row.id !== null && open === row.id
  const moreOf = (row: Row) => (row.id ? atWork(sessionNode(hub, row)) : 0)
  // Not everybody needs the services.
  const updates = hub.tools.filter(({ id, next }) => next && (isAgent(id) || next.does === 'update')).length
  const used = hub.usage.filter(one => one.used >= 1)
  const projects = hub.projects ?? []
  const within = (project: Project) => inside(projects, project)
  const isHere = ({ folder }: Project) => shown !== null && 'project' in shown && shown.project === folder
  const isNeeded = (rows: Row[]) => rows.some(row => isShown(row) || (row.is && row.is !== 'idle') || row.elsewhere)
  const isOpen = (project: Project): boolean =>
    isHere(project) || isNeeded(project.sessions) || within(project).some(isOpen)
  /** Sessions under the names of the programs in which they were started. */
  const sorted = (sessions: Row[], where: string, hasFolder = false) =>
    Object.entries(KINDS).map(([kind, name]) => {
      const rows = sessions.filter(({ from }) => (from ?? 'hub') === kind)
      return (
        rows.length > 0 && (
          <section key={kind} aria-label={`${name} sessions ${where}`}>
            <h3>
              <Mark of={kind as keyof typeof KINDS} name={name} />
            </h3>
            {rows.map(row => (
              <Session
                key={row.id ?? row.log}
                row={row}
                more={moreOf(row)}
                isShown={isShown(row)}
                hasFolder={hasFolder}
                open={() => (row.id ? show({ session: row.id }) : start('open', { log: row.log }))}
              />
            ))}
          </section>
        )
      )
    })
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
        {lastIn(projects, project) > 0 && <span className="hint">{age(lastIn(projects, project))}</span>}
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
      {sorted(project.sessions, `in ${project.name}`)}
      {project.sessions.length === 0 && <p className="hint">No sessions yet.</p>}
      {within(project).map(group)}
    </details>
  )
  return (
    <nav aria-label="Projects and sessions">
      <div className="top">
        <strong>Agent Hub</strong>
        <button type="button" title="Look again" aria-label="Look again" onClick={look}>
          ↻
        </button>
      </div>
      <button type="button" className="row" aria-current={shown === null} onClick={() => show(null)}>
        <span className="name">Overview</span>
        <span className="hint">{workOf(hub)}</span>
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
        {hub.problem && <p className="error">The earlier sessions could not be read: {hub.problem}</p>}
        {!hub.projects && <p className="hint">Reading the projects…</p>}
        {outermost(projects).map(group)}
        {hub.others.length > 0 && (
          <details open={isNeeded(hub.others)}>
            <summary title="Sessions in folders that are in none of your projects">
              <span className="name hint">Other sessions</span>
              <span className="hint">{hub.others.length}</span>
            </summary>
            {sorted(hub.others, 'outside the projects', true)}
          </details>
        )}
        {hub.projects && <AddProject suggested={hub.suggested} add={add} />}
      </div>
      <div className="limits">
        {[...new Set(used.map(({ agent }) => agent))].map(name => {
          const id = hub.tools.find(tool => tool.name === name)?.id ?? 'hub'
          return (
            <div key={name}>
              <strong>
                <Mark of={isAgent(id) ? id : 'hub'} name={name} />
              </strong>
              {used
                .filter(({ agent }) => agent === name)
                .map(one => (
                  <Limit key={one.limit} usage={one} isShort />
                ))}
            </div>
          )
        })}
        <button type="button" onClick={showTools}>
          Agents and limits{updates > 0 && ` (${updates} to do)`}
        </button>
      </div>
    </nav>
  )
}
