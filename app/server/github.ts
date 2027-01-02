// The open pull requests of a project, from GitHub's own command, which also has the sign-in.
import type { Pull, Pulls } from '../shared/types.ts'
import { ask } from './computer.ts'
import { askService } from './services.ts'

const MOST = 50
const FIELDS = 'number,title,url,isDraft,author,headRefName,baseRefName,updatedAt,mergeable,statusCheckRollup'
const BAD = ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']

/** A check of GitHub itself has a status and a conclusion, one from elsewhere a state. */
type Check = {
  workflowName?: string
  name?: string
  context?: string
  startedAt?: string
  status?: string
  conclusion?: string
  state?: string
}
type Said = {
  number: number
  title: string
  url: string
  isDraft: boolean
  author: { login: string } | null
  headRefName: string
  baseRefName: string
  updatedAt: string
  mergeable: string
  statusCheckRollup: Check[] | null
}

/** The repository on GitHub that a folder belongs to, as owner/name, or null. */
export const repositoryOf = async (folder: string) => {
  const address = await ask(['git', '-C', folder, 'remote', 'get-url', 'origin']).then(
    ({ stdout }) => stdout.trim(),
    () => '', // not in Git, or only on this computer
  )
  return /(?:^|[/@])github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(address)?.[1] ?? null
}

const checksOf = (all: Check[]): Pull['checks'] => {
  const byTime = all.toSorted((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''))
  // One can run again. Others can have the same name, in another workflow or from elsewhere.
  const keyOf = ({ workflowName, name, context }: Check) => JSON.stringify([workflowName, name, context])
  const latest = [...new Map(byTime.map(one => [keyOf(one), one])).values()]
  const results = latest.map(({ status, conclusion, state }) =>
    status && status !== 'COMPLETED' ? 'PENDING' : conclusion || state || 'PENDING',
  )
  if (results.some(one => BAD.includes(one))) {
    return 'failed'
  }
  return results.some(one => one === 'PENDING' || one === 'EXPECTED') ? 'running' : results.length > 0 ? 'passed' : null
}

/** Those that are ready come first, then the latest. */
export const readPulls = async (folder: string): Promise<Pulls> => {
  const repository = await repositoryOf(folder)
  if (!repository) {
    return { repository, pulls: [], isAll: true }
  }
  const which = ['--repo', `github.com/${repository}`, '--state', 'open', '--limit', String(MOST)]
  const said: Said[] = JSON.parse(await askService('github', 'pr', 'list', ...which, '--json', FIELDS))
  const pulls = said.map(one => ({
    ...{ number: one.number, title: one.title, address: one.url, isDraft: one.isDraft },
    ...{ author: one.author?.login ?? '', from: one.headRefName, into: one.baseRefName },
    ...{ last: Date.parse(one.updatedAt) / 1000, hasConflicts: one.mergeable === 'CONFLICTING' },
    checks: checksOf(one.statusCheckRollup ?? []),
  }))
  return {
    repository,
    pulls: pulls.sort((a, b) => +a.isDraft - +b.isDraft || b.last - a.last),
    isAll: pulls.length < MOST,
  }
}
