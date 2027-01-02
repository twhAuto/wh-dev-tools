// The open tickets of a project and of the repositories in it. Each ticket system says which backlogs there
// are and what is open in one. Notion is the only one so far; another one needs an entry in SYSTEMS.
import type { Backlog, Ticket, TicketGroup, TicketList } from '../shared/types.ts'
import { askService, readList } from './services.ts'

type System = {
  backlogs: () => Promise<Backlog[]>
  /** The most urgent first. */
  open: (id: string) => Promise<{ tickets: Ticket[]; isAll: boolean }>
}

const MOST = 100 // as many as Notion gives at once
const DONE = /^(done|closed|completed?|cancell?ed|won.?t (do|fix)|resolved|duplicate|archived|released|shipped)$/i
/** The order in which the statuses are shown, by what their names usually mean. */
const ORDER = [/progress|doing|^started/i, /review|verif|test/i, /block|wait/i, /to.?do|not started|ready|next|open/i]
const LATER = /backlog|hold|later|icebox|someday/i

type Text = { plain_text: string }[]
type Option = { id: string; name: string }
type Property = {
  type: string
  title?: Text
  select?: Option | null
  status?: Option | null
  unique_id?: { prefix: string | null; number: number | null }
}
type Options = { options: Option[]; groups?: { name: string; option_ids: string[] }[] }
type Schema = Record<string, { type: string; select?: Options; status?: Options }>

const notion = async (place: string, body?: object) =>
  JSON.parse(await askService('notion', 'api', place, ...(body ? ['--data', JSON.stringify(body)] : [])))
const words = (text: Text = []) => text.map(one => one.plain_text).join('')

/** The name of the property with the priority, and its values in the order that they have in Notion. */
const priorityOf = (schema: Schema) => {
  const isIt = ([name, { type }]: [string, Schema[string]]) => type === 'select' && /^priority$/i.test(name)
  const [name, property] = Object.entries(schema).find(isIt) ?? ['']
  return { name, order: property?.select?.options.map(one => one.name) ?? [] }
}

/** The property that says how far a ticket is, and which of its values mean that nothing is left to do. */
const statusOf = (schema: Schema) => {
  const all = Object.entries(schema)
  const [name, { type, status, select }] = all.find(([, one]) => one.type === 'status') ??
    all.find(([key, one]) => one.type === 'select' && /^(status|state)$/i.test(key)) ?? ['', { type: '' }]
  const complete = status?.groups?.find(group => group.name === 'Complete')?.option_ids ?? []
  const isDone = (one: Option) => (status ? complete.includes(one.id) : DONE.test(one.name))
  return { name, type, done: ((status ?? select)?.options ?? []).filter(isDone).map(one => one.name) }
}

const SYSTEMS: Record<Backlog['system'], System> = {
  notion: {
    async backlogs() {
      const filter = { property: 'object', value: 'data_source' }
      const sort = { timestamp: 'last_edited_time', direction: 'descending' }
      const found: { id: string; title: Text; in_trash?: boolean }[] = []
      for (let next: string | null | undefined; next !== null; ) {
        const from = next ? { start_cursor: next } : {}
        const said = await notion('v1/search', { filter, sort, page_size: MOST, ...from })
        found.push(...said.results)
        next = said.has_more ? said.next_cursor : null
      }
      return found
        .filter(one => !one.in_trash)
        .map(({ id, title }) => ({ system: 'notion', id, name: words(title) || 'Without a name' }))
    },
    async open(id) {
      const { properties: schema } = await notion(`v1/data_sources/${id}`)
      const [status, priority] = [statusOf(schema), priorityOf(schema)]
      const left = status.done.map(name => ({ property: status.name, [status.type]: { does_not_equal: name } }))
      const { results, has_more: hasMore } = await notion(`v1/data_sources/${id}/query`, {
        ...(left.length > 0 ? { filter: { and: left } } : {}),
        sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }],
        page_size: MOST,
      })
      const tickets = (results as { url: string; properties: Record<string, Property> }[]).map(one => {
        const all = Object.values(one.properties)
        const number = all.find(({ type }) => type === 'unique_id')?.unique_id
        const own = one.properties[status.name]
        return {
          id: number?.number ? [number.prefix, number.number].filter(Boolean).join('-') : null,
          name: words(all.find(({ type }) => type === 'title')?.title) || 'Without a name',
          address: one.url,
          status: (own?.status ?? own?.select)?.name ?? null,
          priority: one.properties[priority.name]?.select?.name ?? null,
        }
      })
      const { order } = priority
      const placeOf = ({ priority: own }: Ticket) => (own === null ? order.length : order.indexOf(own))
      return { tickets: tickets.sort((a, b) => placeOf(a) - placeOf(b)), isAll: !hasMore }
    },
  },
}

export const readBacklogs = async () =>
  (await Promise.all(Object.values(SYSTEMS).map(system => system.backlogs()))).flat()

/** What is open in a backlog: a group for each status, work under way first. */
const ticketsIn = async ({ system, id }: Backlog) => {
  const { tickets, isAll } = await SYSTEMS[system].open(id)
  const placeOf = (status: string | null) => {
    const place = ORDER.findIndex(one => one.test(status ?? ''))
    return LATER.test(status ?? '') ? ORDER.length + 1 : place < 0 ? ORDER.length : place
  }
  const groups = [...Map.groupBy(tickets, one => one.status)]
    .map(([status, all]): TicketGroup => ({ status, isLater: LATER.test(status ?? ''), tickets: all }))
    .sort((a, b) => placeOf(a.status) - placeOf(b.status))
  return { groups, isAll }
}

/** Each backlog of a project once: first its own, then those of the repositories in it, by their names. */
export const readTickets = (own: Backlog | null, others: { name: string; backlog: Backlog }[]) => {
  const sorted = others.toSorted((a, b) => a.backlog.name.localeCompare(b.backlog.name) || a.name.localeCompare(b.name))
  const all = [...(own ? [{ name: null, backlog: own }] : []), ...sorted]
  const read = async (users: typeof all): Promise<TicketList> => {
    const [{ backlog }] = users
    const repositories = users.flatMap(({ name }) => name ?? [])
    const { id, name } = backlog
    return { id, name, repositories, ...(await readList(ticketsIn(backlog), { groups: [], isAll: true })) }
  }
  return Promise.all([...Map.groupBy(all, ({ backlog }) => backlog.id).values()].map(read))
}
