import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { Event, Files, HubState, Item, ShownState } from '../shared/types.ts'
import { NoKey, type Shown, call, follow } from './api.ts'
import { moveDraft } from './attachments.ts'
import { Chat } from './Chat.tsx'
import { Back, Head } from './Head.tsx'
import { Started } from './Items.tsx'
import { List } from './List.tsx'
import { WithFiles } from './Markdown.tsx'
import { Overview } from './Overview.tsx'
import { ProjectPage } from './ProjectPage.tsx'
import { usePlaces } from './places.ts'
import { Side } from './Side.tsx'
import { Tools } from './Tools.tsx'
import { type Node, ownRows, treeOf } from './tree.ts'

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
  const { shown, steps, go } = usePlaces()
  const [middle, setMiddle] = useState<Middle | null>(null)
  const [lost, setLost] = useState<Error | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [hasTools, setTools] = useState(false)
  const [mayNotify, setMayNotify] = useState(() => ('Notification' in window ? Notification.permission : 'denied'))

  const show = useCallback((to: Shown | null) => go(to), [go])
  const act = useCallback((doing: Promise<unknown>) => {
    setProblem(null)
    doing.catch(error => (error instanceof NoKey ? setLost(error) : setProblem(error.message)))
  }, [])

  const loadPicture = useCallback(
    (href: string) => call<{ address: string }>('picture', { ...shown, href }).then(({ address }) => address),
    [shown],
  )

  const project = shown && 'project' in shown ? shown.project : null
  const followed = project === null ? shown : null // the list has all that the page of a project shows
  useEffect(() => {
    setMiddle(null)
    setProblem(null)
    let isHere = true
    const goOn = async (instead?: string) => {
      if (instead && followed && 'session' in followed) {
        await moveDraft(followed.session, instead)
      }
      if (isHere) {
        go(instead ? { session: instead } : null, true)
      }
    }
    const stop = follow(
      followed,
      event => {
        setLost(null)
        if (event.type === 'hub') {
          setHub(event.hub)
        } else if (event.type === 'gone') {
          goOn(event.instead)
        } else {
          setMiddle(before => next(before, event))
        }
      },
      setLost,
    )
    return () => {
      isHere = false
      stop()
    }
  }, [followed, go])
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
  const start = (action: 'new' | 'open' | 'assistant' | 'continue', body: object = {}) =>
    act(call<{ session: string }>(action, body).then(({ session }) => show({ session })))
  const add = (folder: string) => {
    const adding = call('add', { folder })
    act(adding)
    return adding
  }
  const openFile = (href: string) => act(call('file', { ...shown, href }))
  const tree = shown && treeOf(hub, shown)
  const open = ({ shown: to, log }: Node) => (to ? show(to) : log && start('open', { log }))
  return (
    <WithFiles open={openFile} load={loadPicture}>
      <div className={shown && project === null ? 'app' : 'app wide'}>
        <List
          hub={hub}
          shown={shown}
          show={show}
          start={start}
          add={add}
          look={() => act(call('look'))}
          showTools={() => setTools(true)}
        />
        <Back value={steps > 0 ? () => history.back() : null}>
          {!shown ? (
            <Overview
              hub={hub}
              open={open}
              show={show}
              start={start}
              add={add}
              remove={one => act(call('remove', { project: one }))}
            />
          ) : project !== null ? (
            <ProjectPage
              hub={hub}
              folder={project}
              file={shown && 'file' in shown ? shown.file : undefined}
              show={show}
              open={open}
              start={start}
              showTools={() => setTools(true)}
              act={act}
            />
          ) : middle ? (
            <Started value={started}>
              <Chat
                key={JSON.stringify(shown)}
                shown={shown}
                {...middle}
                hub={hub}
                tree={tree}
                open={open}
                continueHere={() => start('continue', { session })}
                move={(to, isInstead) => go({ session: to }, isInstead)}
                showTools={() => setTools(true)}
                act={act}
              />
            </Started>
          ) : (
            <main>
              <Head />
              <p className="empty">One moment…</p>
            </main>
          )}
        </Back>
        {shown && project === null && (
          <Side files={middle?.files ?? null} tree={tree} shown={shown} open={open} openFile={openFile} />
        )}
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
    </WithFiles>
  )
}
