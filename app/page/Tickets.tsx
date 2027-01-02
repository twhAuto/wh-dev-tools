// The open tickets of a project, and where the owner says that they are. Each one opens in its ticket system.
import { useState } from 'react'

import type { Backlog, Needs, Ticket, Tickets as Said } from '../shared/types.ts'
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

const GONE = 'gone' // stands for a list that can no longer be picked

type Props = { project: string; showTools: () => void; act: (doing: Promise<unknown>) => void }

export const Tickets = ({ project, showTools, act }: Props) => {
  const { answer, problem, put } = useAnswer<Said | Needs>('tickets', project)
  const [choice, setChoice] = useState<{ backlogs: Backlog[] } | Needs | 'asked' | 'made' | null>(null)
  const said = answer && 'groups' in answer ? answer : null
  const needs = [choice, answer].find(one => one && typeof one === 'object' && 'needs' in one) as Needs | undefined
  const lists = choice && typeof choice === 'object' && 'backlogs' in choice ? choice.backlogs : null
  const isThere = said !== null && (!said.backlog || lists?.some(({ id }) => id === said.backlog?.id))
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
    const keeping = call<Said | Needs>('backlog', { project, backlog })
    act(keeping.then(put).finally(() => setChoice(null)))
  }
  return (
    <section aria-label="Tickets">
      <h2>
        Tickets
        {said?.backlog && <span className="hint">{said.backlog.name}</span>}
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
          <select
            aria-label="Where the tickets are"
            value={isThere ? (said?.backlog?.id ?? '') : GONE}
            onChange={event => choose(event.target.value)}
          >
            {!isThere && (
              <option value={GONE} disabled>
                Choose…
              </option>
            )}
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
      {said?.backlog && said.groups.length === 0 && <p className="hint">None is open.</p>}
      {said?.groups.map(({ status, isLater, tickets }) => (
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
      {said && !said.isAll && <p className="hint">Only the 100 that changed last are shown.</p>}
    </section>
  )
}
