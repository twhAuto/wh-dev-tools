import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { Event, Files, HubState, Item, ShownState } from '../shared/types.ts'
import { NoKey, type Shown, call, follow } from './api.ts'
import { Chat } from './Chat.tsx'
import { Started } from './Items.tsx'
import { List } from './List.tsx'
import { OpenFile } from './Markdown.tsx'
import { Overview } from './Overview.tsx'
import { Side } from './Side.tsx'
import { Tools } from './Tools.tsx'
import { ownRows, treeOf } from './tree.ts'

const SHOWN = 'agent-hub-shown'

type Middle = { items: Item[]; state: ShownState; files: Files | null }

/** The middle after an event. Items keep their place when they change. */
const next = (middle: Middle | null, event: Event): Middle | null => {
  if (event.type === 'all') {
    return { items: event.items, state: event.state, files: event.files }
  }
  if (!middle) {
    return null
  }
  if (event.type === 'items') {
    const all = new Map(middle.items.map(item => [item.id, item]))
    event.items.forEach(item => all.set(item.id, item))
    return { ...middle, items: [...all.values()] }
  }
  return event.type === 'state' || event.type === 'files' ? { ...middle, ...event } : middle
}

const readShown = (): Shown | null => JSON.parse(sessionStorage.getItem(SHOWN) ?? 'null')

/** Say in the title how many sessions need the owner, and tell them when the window is not in front. */
const useCalls = (hub: HubState | null, show: (shown: Shown) => void) => {
  const waiting = hub ? ownRows(hub).filter(({ is }) => is === 'waiting') : []
  const known = useRef(new Set<string>())
  useEffect(() => {
    document.title = waiting.length > 0 ? `(${waiting.length}) Agent Hub` : 'Agent Hub'
    for (const { id, name } of waiting) {
      const isNew = id !== null && !known.current.has(id)
      if (isNew && !document.hasFocus() && 'Notification' in window && Notification.permission === 'granted') {
        const note = new Notification(`${name ?? 'A session'} needs your answer.`)
        note.onclick = () => {
          window.focus()
          show({ session: id })
        }
      }
    }
    known.current = new Set(waiting.map(({ id }) => id ?? ''))
  })
}

export const App = () => {
  const [hub, setHub] = useState<HubState | null>(null)
  const [shown, setShown] = useState(readShown)
  const [middle, setMiddle] = useState<Middle | null>(null)
  const [lost, setLost] = useState<Error | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [hasTools, setTools] = useState(false)
  const [mayNotify, setMayNotify] = useState(() => ('Notification' in window ? Notification.permission : 'denied'))

  const show = useCallback((to: Shown | null) => {
    sessionStorage.setItem(SHOWN, JSON.stringify(to))
    setMiddle(null)
    setShown(to)
    setProblem(null)
  }, [])
  const act = useCallback((doing: Promise<unknown>) => {
    setProblem(null)
    doing.catch(error => (error instanceof NoKey ? setLost(error) : setProblem(error.message)))
  }, [])

  useEffect(
    () =>
      follow(
        shown,
        event => {
          setLost(null)
          if (event.type === 'hub') {
            setHub(event.hub)
          } else if (event.type === 'gone') {
            show(null)
          } else {
            setMiddle(before => next(before, event))
          }
        },
        setLost,
      ),
    [shown, show],
  )
  useCalls(hub, show)
  const session = shown && 'session' in shown ? shown.session : null
  const started = useMemo(() => {
    const helpers = hub && session ? ownRows(hub).find(({ id }) => id === session)?.helpers : null
    return new Map(helpers?.map(({ id, call }) => [call, () => show({ session: session!, helper: id })]))
  }, [hub, session, show])

  if (lost instanceof NoKey) {
    return (
      <div className="alone">
        <h1>Agent Hub</h1>
        <p>This window cannot talk to Agent Hub: it was opened without its key, or Agent Hub was started again.</p>
        <p>
          Open it with the command <code>agent-hub</code>. Sessions at work go on.
        </p>
      </div>
    )
  }
  if (!hub) {
    return <div className="alone">{lost ? 'Agent Hub does not answer. Trying again…' : 'One moment…'}</div>
  }
  const start = (action: 'new' | 'open' | 'assistant', body: object = {}) =>
    act(call<{ session: string }>(action, body).then(({ session }) => show({ session })))
  const openFile = (href: string) => act(call('file', { ...shown, href }))
  const tree = shown && treeOf(hub, shown)
  return (
    <OpenFile value={openFile}>
      <div className={shown ? 'app' : 'app wide'}>
        <List
          hub={hub}
          shown={shown}
          show={show}
          start={start}
          look={() => act(call('look'))}
          showTools={() => setTools(true)}
        />
        {!shown ? (
          <Overview hub={hub} show={show} />
        ) : middle ? (
          <Started value={started}>
            <Chat key={JSON.stringify(shown)} shown={shown} {...middle} tree={tree} show={show} act={act} />
          </Started>
        ) : (
          <main>
            <p className="empty">One moment…</p>
          </main>
        )}
        {shown && <Side files={middle?.files ?? null} tree={tree} shown={shown} show={show} openFile={openFile} />}
        <div className="messages">
          {lost && <p role="status">Agent Hub does not answer. Trying again…</p>}
          {problem && (
            <p role="alert">
              {problem}
              <button type="button" onClick={() => setProblem(null)}>
                Close
              </button>
            </p>
          )}
          {mayNotify === 'default' && (
            <p>
              Shall your computer tell you when a session needs you?
              <button type="button" onClick={() => Notification.requestPermission().then(setMayNotify)}>
                Yes
              </button>
              <button type="button" onClick={() => setMayNotify('denied')}>
                Not now
              </button>
            </p>
          )}
        </div>
        {hasTools && (
          <Tools
            tools={hub.tools}
            usage={hub.usage}
            press={tool => act(call('tool', { tool }))}
            look={() => act(call('look'))}
            close={() => setTools(false)}
          />
        )}
      </div>
    </OpenFile>
  )
}
