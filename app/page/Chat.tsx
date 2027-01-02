// The middle of the window: a chat, or what a worker or sub-agent does.
import { useEffect, useLayoutEffect, useRef } from 'react'

import type { Answer, HubState, Item, ShownState, WorkerState } from '../shared/types.ts'
import { type Shown, call } from './api.ts'
import { Composer } from './Composer.tsx'
import { Head } from './Head.tsx'
import { ItemView } from './Items.tsx'
import { KINDS } from './List.tsx'
import { Mark } from './Mark.tsx'
import { Choice, Menu } from './Menu.tsx'
import { type Node, inside, outermost, pathTo, projectWith } from './tree.ts'

/** The project under which a session is listed, and a way to another one. */
const Place = ({ hub, session, act }: { hub: HubState; session: string } & Pick<Props, 'act'>) => {
  const all = hub.projects ?? []
  const own = projectWith(hub, session)
  return (
    <Menu
      label="Project"
      title="The project under which this session is listed"
      name={own?.name ?? 'No project'}
      isBelow
    >
      {close => (
        <>
          <p className="hint">List this session under another project. The folder in which it works stays the same.</p>
          {outermost(all)
            .flatMap(root => [root, ...inside(all, root)])
            .map(({ name, folder }) => (
              <Choice
                key={folder}
                name={name}
                about={folder}
                isChosen={folder === own?.folder}
                choose={() => {
                  close()
                  act(call('move', { session, project: folder }))
                }}
              />
            ))}
        </>
      )}
    </Menu>
  )
}

const LAYERS = { worker: 'Worker', helper: 'Sub-agent' }
const NEAR = 80 // pixels from the end that still count as the end

type Props = {
  shown: Shown
  items: Item[]
  state: ShownState
  hub: HubState
  tree: Node | null
  open: (node: Node) => void
  /** Go on with this session in a new one of Agent Hub. */
  continueHere: () => void
  move: (session: string, isInstead: boolean) => void
  showTools: () => void
  act: (doing: Promise<unknown>) => void
}

export const Chat = ({ shown, items, state, hub, tree, open, continueHere, move, showTools, act }: Props) => {
  const log = useRef<HTMLDivElement>(null)
  const isAtEnd = useRef(true)
  const reply = useRef((item: string, answer: Answer) => act(call('answer', { ...shown, item, answer }))).current
  useLayoutEffect(() => {
    if (isAtEnd.current && items) {
      log.current?.scrollTo({ top: log.current.scrollHeight })
    }
  }, [items])
  useEffect(() => {
    const toEnd = () => isAtEnd.current && log.current?.scrollTo({ top: log.current.scrollHeight })
    window.addEventListener('resize', toEnd)
    return () => window.removeEventListener('resize', toEnd)
  }, [])
  const isChat = state.kind === 'chat'
  const from = isChat ? (state.from ?? 'hub') : null
  const above = tree ? pathTo(tree, shown).slice(0, -1) : []
  // An assistant leads the work in all projects, so it is listed in none.
  const session = isChat && 'session' in shown ? shown.session : null
  const isAssistant = session !== null && hub.assistant?.id === session
  const isListed = session && (projectWith(hub, session) || hub.others.some(({ id }) => id === session))
  return (
    <main className={from ?? (state as WorkerState).agent}>
      <Head>
        {above.length > 0 && (
          <nav aria-label="Started by">
            {above.map(node => (
              <span key={node.key}>
                {node.shown ? (
                  <button type="button" className="link" onClick={() => open(node)}>
                    {node.name}
                  </button>
                ) : (
                  node.name
                )}
                {' ›'}
              </span>
            ))}
          </nav>
        )}
        {isListed && hub.projects && hub.projects.length > 0 && <Place {...{ hub, session, act }} />}
        <h1>{state.name ?? 'New session'}</h1>
        {from && <Mark of={from} name={`${KINDS[from]} session`} />}
        {from === (isChat ? 'hub' : null) && <Mark of={state.agent} />}
        <span className="hint" title={isChat ? state.folder : undefined}>
          {isAssistant ? 'all projects' : isChat ? state.folder : `${LAYERS[state.kind]} · ${state.about}`}
        </span>
        {isChat && state.from && (
          <>
            <span className="space" />
            <button
              type="button"
              title={`Start a new session that knows what was said here, and in which any agent can answer. This ${KINDS[state.from]} session stays as it is.`}
              onClick={continueHere}
            >
              Continue as Agent Hub session
            </button>
          </>
        )}
      </Head>
      <div
        ref={log}
        className="log"
        role="log"
        aria-label="Chat"
        onScroll={({ currentTarget: one }) => {
          isAtEnd.current = one.scrollHeight - one.scrollTop - one.clientHeight < NEAR
        }}
      >
        {items.length === 0 && (
          <p className="empty">
            {isAssistant
              ? 'The assistant leads the work in all your projects. Say which one you mean.'
              : isChat
                ? `A session in ${state.folder}`
                : 'It has not done anything yet.'}
          </p>
        )}
        {items.map(item => (
          <ItemView key={item.id} item={item} reply={reply} />
        ))}
      </div>
      {isChat && 'session' in shown ? (
        <Composer {...{ state, hub, act, move, showTools }} session={shown.session} />
      ) : (
        <footer>
          <p className="hint">
            {state.kind === 'helper'
              ? 'You can watch this sub-agent. To change something or to stop it, go to the session that started it.'
              : 'You can watch this worker and stop it. To change something, write to the session that started the task.'}
          </p>
          {state.kind === 'worker' && state.is === 'working' && (
            <button type="button" onClick={() => act(call('stop', shown))}>
              Stop
            </button>
          )}
        </footer>
      )}
    </main>
  )
}
