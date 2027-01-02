// The open tickets of a project and of the repositories in it, and where the owner says that those of the
// project are. Each ticket opens in its ticket system.
import { useState } from 'react'

import type { Backlog, Needs, Ticket, TicketList, Tickets as Said } from '../shared/types.ts'
import { useAnswer } from './answer.ts'
import { call } from './api.ts'
import { SetUp } from './SetUp.tsx'

const Row = ({ ticket: { id, name, address, priority } }: { ticket: Ticket }) => (
  <li>
    <a className="agent task ticket" href={address} target="_blank" rel="noopener noreferrer" title={name}>
      {id && <span className="hint">{id}</span>}
      <span>{name}</span>
      {priority && <span className="hint">{priority}</span>}
    </a>
  </li>
)

const List = ({ list: { name, repositories, groups, isAll, problem } }: { list: TicketList }) => (
  <section aria-label={name}>
    <h3>
      {name} {repositories.length > 0 && <span className="hint">{repositories.join(', ')}</span>}
    </h3>
    {problem ? <p className="note error">{problem}</p> : groups.length === 0 && <p className="hint">None is open.</p>}
    {groups.map(({ status, isLater, tickets }) => (
      <details key={status} open={!isLater}>
        <summary>
          {status ?? 'Without a status'} <span className="hint">{tickets.length}</span>
        </summary>
        <ul className="tree">
          {tickets.map(one => (
            <Row key={one.address} ticket={one} />
          ))}
        </ul>
      </details>
    ))}
    {!isAll && <p className="hint">Only the 100 that changed last are shown.</p>}
  </section>
)

type Props = { project: string; showTools: () => void; act: (doing: Promise<unknown>) => void }

export const Tickets = ({ project, showTools, act }: Props) => {
  const { answer, problem, again } = useAnswer<Said | Needs>('tickets', project)
  const [choice, setChoice] = useState<{ backlogs: Backlog[] } | Needs | 'asked' | 'made' | null>(null)
  const said = answer && 'lists' in answer ? answer : null
  const needs = [choice, answer].find(one => one && typeof one === 'object' && 'needs' in one) as Needs | undefined
  const lists = choice && typeof choice === 'object' && 'backlogs' in choice ? choice.backlogs : null
  const ask = () => {
    setChoice('asked')
    const asking = call<{ backlogs: Backlog[] } | Needs>('backlogs')
    act(
      asking.then(setChoice, error => {
        setChoice(null)
        throw error
      }),
    )
  }
  const choose = (backlog: string) => {
    setChoice('made') // another one can be made when this one is kept
    const keeping = call('backlog', { project, backlog })
    act(keeping.then(again).finally(() => setChoice(null)))
  }
  return (
    <section aria-label="Tickets">
      <h2>
        Tickets
        {(said || problem) && !choice && (
          <button type="button" className="link" onClick={ask}>
            {said && !said.backlog ? 'Choose where they are' : 'Change'}
          </button>
        )}
      </h2>
      {choice === 'asked' && <p className="hint">Asking for the lists of tickets…</p>}
      {choice === 'made' && <p className="hint">One moment…</p>}
      {lists && (
        <p className="buttons">
          <select aria-label="Where the tickets are" value="choose" onChange={event => choose(event.target.value)}>
            <option value="choose" disabled>
              Choose…
            </option>
            <option value="">This project has no tickets</option>
            {lists.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => setChoice(null)}>
            Cancel
          </button>
        </p>
      )}
      {problem && <p className="note error">{problem}</p>}
      {needs && <SetUp service={needs.needs} showTools={showTools} />}
      {said?.lists.map(one => (
        <List key={one.id} list={one} />
      ))}
    </section>
  )
}
