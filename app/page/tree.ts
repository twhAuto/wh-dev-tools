// Who started whom: Agent Hub, its sessions, their workers and sub-agents, and the sub-agents of those.
import type { Helper, HubState, Row, Run } from '../shared/types.ts'
import type { Shown } from './api.ts'
import type { Provider } from './Mark.tsx'

export type Sign = 'working' | 'waiting' | 'news' | 'done' | 'failed' | 'stopped' | 'next' | 'idle'
export type Node = {
  key: string
  name: string
  layer: 'Agent Hub' | 'Session' | 'Split task' | 'Worker' | 'Sub-agent'
  /** Null for a split task, which only holds its workers. */
  agent: Provider | 'hub' | null
  sign: Sign
  about: string
  reason?: string
  shown: Shown | null
  inside: Node[]
}

const SESSION = { working: 'at work', background: 'at work', waiting: 'needs your answer', idle: 'not at work' }
const PART: Record<string, Sign> = { waiting: 'next', working: 'working', passed: 'done', failed: 'failed' }

/** Every session that Agent Hub knows by itself. */
export const ownRows = ({ assistant, projects }: HubState) => [
  ...(assistant ? [assistant] : []),
  ...(projects ?? []).flatMap(({ sessions }) => sessions.filter(({ id }) => id)),
]

export const runNode = ({ name: run, title, state, reason, isRunning, parts }: Run): Node => ({
  ...{ key: run, name: title, layer: 'Split task', agent: null, about: state, reason, shown: null },
  sign: isRunning ? 'working' : /fail|stop/.test(state) ? 'failed' : 'done',
  inside: parts.map(({ name, agent, state: is, about, reason: why }) => ({
    ...{ key: `${run}/${name}`, name, layer: 'Worker', agent, about, reason: why, inside: [] },
    ...{ sign: PART[is] ?? 'stopped', shown: { run, part: name } },
  })),
})

const helperNode = (session: string, helper: Helper, all: Helper[]): Node => ({
  ...{ key: helper.id, name: helper.name, layer: 'Sub-agent', agent: 'claude', sign: helper.state },
  ...{ about: helper.about, shown: { session, helper: helper.id } },
  inside: all.filter(({ parent }) => parent === helper.id).map(one => helperNode(session, one, all)),
})

/** A session with everything that it started. Every session of Agent Hub runs on Claude Code. */
export const sessionNode = ({ runs }: HubState, { id, name, is, hasNews, helpers }: Row): Node => {
  const known = new Set(helpers.map(one => one.id))
  const sign = hasNews && is !== 'waiting' ? 'news' : is === 'background' ? 'working' : (is ?? 'idle')
  return {
    ...{ key: id!, name: name ?? 'New session', layer: 'Session', agent: 'claude', sign, shown: { session: id! } },
    about: `${hasNews && is !== 'waiting' ? 'new, ' : ''}${SESSION[is ?? 'idle']}`,
    inside: [
      ...runs.filter(({ session }) => session === id).map(runNode),
      ...helpers.filter(({ parent }) => !parent || !known.has(parent)).map(helper => helperNode(id!, helper, helpers)),
    ],
  }
}

export const isBusy = (node: Node): boolean =>
  node.sign === 'working' || node.sign === 'waiting' || node.inside.some(isBusy)

/** How many agents are at work below a node. */
export const atWork = ({ inside }: Node): number =>
  inside.reduce((sum, one) => sum + (one.agent && one.sign === 'working' ? 1 : 0) + atWork(one), 0)

/** Agent Hub with its sessions: first those that do something, then the latest. */
export const hubNode = (hub: HubState): Node => {
  const rows = ownRows(hub).sort((a, b) => b.last - a.last)
  const nodes = rows.map(row => ({ ...sessionNode(hub, row), where: row.folder.split('/').at(-1) }))
  const first = (node: Node) => (node.sign === 'waiting' ? 0 : isBusy(node) ? 1 : node.sign === 'news' ? 2 : 3)
  const inside = nodes
    .sort((a, b) => first(a) - first(b))
    .map(({ where, ...node }) => ({ ...node, about: `${node.about}, in ${where}` }))
  const busy = inside.filter(isBusy).length
  return {
    ...{ key: 'hub', name: 'Agent Hub', layer: 'Agent Hub', agent: 'hub', shown: null, inside },
    sign: busy ? 'working' : 'idle',
    about: busy ? `${busy} ${busy === 1 ? 'session' : 'sessions'} at work` : 'nothing is at work',
  }
}

/** The tree around what is open: its session with all that it started, or the task of a worker without one. */
export const treeOf = (hub: HubState, shown: Shown): Node | null => {
  const run = 'run' in shown ? hub.runs.find(({ name }) => name === shown.run) : undefined
  const id = 'session' in shown ? shown.session : run?.session
  const row = ownRows(hub).find(one => one.id === id)
  return row ? sessionNode(hub, row) : run ? runNode(run) : null
}

export const isSame = (one: Shown | null, other: Shown | null) => {
  const all = ({ session, helper, run, part }: Record<string, string>) => [session, helper, run, part].join()
  return one !== null && other !== null && all(one as never) === all(other as never)
}

/** From the top of the tree to what is open. */
export const pathTo = (node: Node, shown: Shown): Node[] => {
  if (isSame(node.shown, shown)) {
    return [node]
  }
  const rest = node.inside.map(one => pathTo(one, shown)).find(path => path.length > 0)
  return rest ? [node, ...rest] : []
}
