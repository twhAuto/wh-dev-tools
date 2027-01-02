// The open pull requests of a project. Each one opens on GitHub.
import type { Needs, Pull, Pulls as Said } from '../shared/types.ts'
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

export const Pulls = ({ project, showTools }: { project: string; showTools: () => void }) => {
  const { answer, problem } = useAnswer<Said | Needs>('pulls', project)
  if (!problem && (!answer || ('repository' in answer && !answer.repository))) {
    return null // nothing to show for a project that is not on GitHub
  }
  const said = answer && 'pulls' in answer ? answer : null
  return (
    <section aria-label="Pull requests">
      <h2>
        Pull requests
        {said && (
          <a href={`https://github.com/${said.repository}/pulls`} target="_blank" rel="noopener noreferrer">
            {said.repository}
          </a>
        )}
      </h2>
      {problem && <p className="note error">{problem}</p>}
      {answer && 'needs' in answer && <SetUp service={answer.needs} showTools={showTools} />}
      {said?.pulls.length === 0 && <p className="hint">None is open.</p>}
      <ul className="tree">
        {said?.pulls.map(pull => (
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
      {said && !said.isAll && <p className="hint">There are more on GitHub.</p>}
    </section>
  )
}
