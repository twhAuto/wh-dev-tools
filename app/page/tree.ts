// Who started whom: Agent Hub, its sessions, their workers and sub-agents, and the sub-agents of those.
import type { Agent, Helper, HubState, Project, Row, Run } from '../shared/types.ts'
import type { Shown } from './api.ts'

export type Sign = 'working' | 'waiting' | 'news' | 'done' | 'failed' | 'stopped' | 'next' | 'idle'
export type Node = {
  key: string
  name: string
  layer: 'Agent Hub' | 'Project' | 'Repository' | 'Session' | 'Split task' | 'Worker' | 'Sub-agent'
  /** Who answers or works. Null for a project and a split task, which only hold others. */
  agent: Agent | 'hub' | null
  /** Whether Agent Hub started it for the owner, whoever answers in it. It has the colour of Agent Hub then. */
  isOurs?: boolean
  sign: Sign
  about: string
  reason?: string
  shown: Shown | null
  /** A session that was not opened in Agent Hub yet. */
  log?: string
  inside: Node[]
}

const SESSION = { working: 'at work', background: 'at work', waiting: 'needs your answer', idle: 'not at work' }
const PART: Record<string, Sign> = { waiting: 'next', working: 'working', passed: 'done', failed: 'failed' }

/** Every session that Agent Hub knows by itself. */
export const ownRows = ({ assistant, projects, others }: HubState) => [
  ...(assistant ? [assistant] : []),
  ...[...(projects ?? []).flatMap(({ sessions }) => sessions), ...others].filter(({ id }) => id),
]

/** The project under which a session is listed. */
export const projectWith = ({ projects }: HubState, session: string) =>
  projects?.find(({ sessions }) => sessions.some(({ id }) => id === session))

/** The name of a folder, without those around it. */
export const nameIn = (folder: string) => folder.split('/').at(-1) || folder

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

/** A session with everything that it started. */
export const sessionNode = ({ runs }: HubState, { id, name, agent, from, is, hasNews, helpers }: Row): Node => {
  const known = new Set(helpers.map(one => one.id))
  const sign = hasNews && is !== 'waiting' ? 'news' : is === 'background' ? 'working' : (is ?? 'idle')
  return {
    ...{ key: id!, name: name ?? 'New session', layer: 'Session', agent, sign, shown: { session: id! } },
    isOurs: !from,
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

/** First those that need the owner, then those at work, those with news, and the others as they were. */
const inOrder = (nodes: Node[]) => {
  const first = (node: Node) => (node.sign === 'waiting' ? 0 : isBusy(node) ? 1 : node.sign === 'news' ? 2 : 3)
  return [...nodes].sort((a, b) => first(a) - first(b))
}

export const inAll = (nodes: Node[]) => {
  const busy = nodes.filter(isBusy).length
  return busy ? `${busy} ${busy === 1 ? 'session' : 'sessions'} at work` : 'nothing is at work'
}

/** How long ago something was. */
export const age = (last: number) => {
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - last) / 60))
  const hours = Math.round(minutes / 60)
  return minutes < 60 ? `${minutes} min` : hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`
}

/** The repositories in a project that the owner added. */
export const inside = (all: Project[], { folder }: Project) => all.filter(({ root }) => root === folder)

/** When something was last done in a project, or in a repository inside it. */
export const lastIn = (all: Project[], project: Project) =>
  Math.max(project.last, ...inside(all, project).map(({ last }) => last))

/** The projects that the owner added, latest first. */
export const outermost = (all: Project[]) =>
  all.filter(({ root }) => root === null).sort((a, b) => lastIn(all, b) - lastIn(all, a))

/** A project with its sessions, also those that Agent Hub only knows from their logs, and the repositories in it. */
export const projectNode = (hub: HubState, project: Project): Node => {
  const { folder, name, root } = project
  const sessions = project.sessions.map((row): Node => {
    if (row.id) {
      const node = sessionNode(hub, row)
      return { ...node, about: node.sign === 'idle' ? `${node.about}, ${age(row.last)} ago` : node.about }
    }
    const about = row.isInUse ? 'in use elsewhere' : `not at work, ${age(row.last)} ago`
    return {
      ...{ key: row.log!, name: row.name ?? 'Without a name', layer: 'Session', agent: row.agent, sign: 'idle', about },
      ...{ shown: null, log: row.log!, inside: [] },
    }
  })
  const others = inside(hub.projects ?? [], project).map(one => projectNode(hub, one))
  return {
    ...{ key: folder, name, layer: root ? 'Repository' : 'Project', agent: null, shown: { project: folder } },
    ...{ sign: [...sessions, ...others].some(isBusy) ? 'working' : 'idle', about: inAll(sessions) },
    inside: [...inOrder(sessions), ...inOrder(others)],
  }
}

/** Agent Hub with its sessions. */
export const hubNode = (hub: HubState): Node => {
  const rows = ownRows(hub).sort((a, b) => b.last - a.last)
  const nodes = rows.map(row => ({
    ...sessionNode(hub, row),
    where: projectWith(hub, row.id!)?.name ?? nameIn(row.folder),
  }))
  const inside = inOrder(nodes.map(({ where, ...node }) => ({ ...node, about: `${node.about}, in ${where}` })))
  return {
    ...{ key: 'hub', name: 'Agent Hub', layer: 'Agent Hub', agent: 'hub', shown: null, inside },
    sign: inside.some(isBusy) ? 'working' : 'idle',
    about: inAll(inside),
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
  const all = (place: Record<string, string>) =>
    ['project', 'session', 'helper', 'run', 'part'].map(one => place[one]).join()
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
