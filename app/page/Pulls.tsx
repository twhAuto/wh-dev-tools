// The open pull requests of a project and of the repositories in it. Each one opens on GitHub.
import { Fragment } from 'react'

import type { Needs, Pull, PullList, Pulls as Said } from '../shared/types.ts'
import { useAnswer } from './answer.ts'
import { SetUp } from './SetUp.tsx'
import { age } from './tree.ts'

const CHECKS = { passed: 'checks passed', failed: 'checks failed', running: 'checks running' }

const Sign = ({ pull: { checks, hasConflicts } }: { pull: Pull }) => {
  if (checks === 'failed' || hasConflicts) {
    return <span className="sign failed">✗</span>
  }
  return checks === 'running' ? (
    <span className="dot working" />
  ) : (
    <span className={`sign ${checks ? 'done' : ''}`}>{checks ? '✓' : '·'}</span>
  )
}

const about = ({ isDraft, checks, hasConflicts, into, last }: Pull) =>
  [
    isDraft ? 'draft' : 'ready',
    checks ? CHECKS[checks] : 'no checks',
    hasConflicts && 'has conflicts',
    `into ${into}`,
    `${age(last)} ago`,
  ]
    .filter(Boolean)
    .join(' · ')

const Repository = ({ name }: { name: string }) => (
  <a href={`https://github.com/${name}/pulls`} target="_blank" rel="noopener noreferrer">
    {name}
  </a>
)

const Repositories = ({ lists }: { lists: PullList[] }) =>
  lists.map(({ id }, place) => (
    <Fragment key={id}>
      {place > 0 && ', '}
      <Repository name={id} />
    </Fragment>
  ))

const List = ({ list: { id, open, isAll, problem } }: { list: PullList }) => (
  <section aria-label={id}>
    <h3>
      <Repository name={id} /> {problem && <span className="hint">as last seen</span>}
    </h3>
    <ul className="tree">
      {open.map(pull => (
        <li key={pull.number}>
          <a
            className="agent task"
            href={pull.address}
            target="_blank"
            rel="noopener noreferrer"
            title={`${pull.title}\n${pull.from}, by ${pull.author}`}
          >
            <span className="name">
              <Sign pull={pull} />
              <span>
                #{pull.number} {pull.title}
              </span>
            </span>
            <span className="about">{about(pull)}</span>
          </a>
        </li>
      ))}
    </ul>
    {!isAll && <p className="hint">There are more on GitHub.</p>}
  </section>
)

export const Pulls = ({ project, showTools }: { project: string; showTools: () => void }) => {
  const { answer, problem } = useAnswer<Said | Needs>('pulls', project)
  const lists = answer && 'lists' in answer ? answer.lists : null
  if (!problem && (!answer || lists?.length === 0)) {
    return null // nothing to show for a project that is not on GitHub
  }
  const failed = Map.groupBy(lists?.filter(one => one.problem) ?? [], one => one.problem)
  const empty = lists?.filter(one => !one.problem && one.open.length === 0) ?? []
  return (
    <section aria-label="Pull requests">
      <h2>Pull requests</h2>
      {problem && <p className="note error">{problem}</p>}
      {answer && 'needs' in answer && <SetUp service={answer.needs} showTools={showTools} />}
      {[...failed].map(([reason, ones]) => (
        <p key={reason} className="note error">
          <Repositories lists={ones} />: {reason}
        </p>
      ))}
      {lists
        ?.filter(({ open }) => open.length > 0)
        .map(one => (
          <List key={one.id} list={one} />
        ))}
      {empty.length > 0 && (
        <p className="hint">
          None is open in <Repositories lists={empty} />.
        </p>
      )}
    </section>
  )
}
