// The middle of the window: a chat, or what a worker does.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { Answer, Ask, ChatState, Item, Mode, ShownState } from '../shared/types.ts'
import { type Shown, call } from './api.ts'
import { ItemView, MODES } from './Items.tsx'
import { KINDS } from './List.tsx'

const STATES = {
  idle: '',
  working: 'Working…',
  background: 'A command is still running',
  waiting: 'Needs your answer',
}
const FROM = {
  claude:
    'Your message goes on in this same Claude Code session, which knows all that was said. For something new, start a session with + instead.',
  codex: 'Your message starts a new session in Agent Hub, which reads the log of this Codex session first.',
}
const NEAR = 80 // pixels from the end that still count as the end

type Props = { shown: Shown; items: Item[]; state: ShownState; act: (doing: Promise<unknown>) => void }

/** What the owner has to answer before the message goes out. */
const Question = ({ ask, answer }: { ask: Ask; answer: (yes: boolean) => void }) => {
  const isTrust = ask.ask === 'trust'
  return (
    <section className="card open" role="alertdialog" aria-label="Before this is sent">
      <h4>
        {isTrust ? `Do you trust everything in ${ask.folder}?` : 'This session is open in another window or terminal.'}
      </h4>
      <p>
        {isTrust
          ? 'A chat in a folder uses its Claude Code settings. They can run programs without asking you.'
          : 'If two chats go on with the same session, their work can get mixed up.'}
      </p>
      <div className="buttons">
        <button type="button" className="primary" onClick={() => answer(true)}>
          {isTrust ? 'Trust this folder' : 'Go on anyway'}
        </button>
        <button type="button" onClick={() => answer(false)}>
          Do not send
        </button>
      </div>
    </section>
  )
}

const Composer = ({ session, state, act }: { session: string; state: ChatState; act: Props['act'] }) => {
  const draft = `agent-hub-draft-${session}`
  const [text, setText] = useState(() => sessionStorage.getItem(draft) ?? '')
  const [asked, setAsked] = useState<{ ask: Ask; said: object } | null>(null)
  const write = (value: string) => {
    setText(value)
    sessionStorage.setItem(draft, value)
  }
  const send = async (message: string, said: object) => {
    // What was not sent goes back, also when another session is shown by now.
    const back = () => write([message, sessionStorage.getItem(draft)].filter(Boolean).join('\n'))
    try {
      const reply = await call<Partial<Ask>>('send', { session, text: message, ...said })
      if (reply.ask) {
        back()
        setAsked({ ask: reply as Ask, said })
      }
    } catch (error) {
      back()
      throw error
    }
  }
  const submit = (said = {}) => {
    const message = text.trim()
    if (message) {
      write('')
      act(send(message, said))
    }
  }
  const answer = (isYes: boolean) => {
    const { ask, said } = asked!
    setAsked(null)
    if (isYes) {
      submit({ ...said, ...(ask.ask === 'trust' ? { trusts: ask.folder } : { goesOn: true }) })
    }
  }
  const { models, model } = state
  const names = models.some(({ value }) => value === 'default')
    ? models
    : [{ value: '', name: 'Default model', about: '' }, ...models]
  return (
    <footer>
      {asked && <Question ask={asked.ask} answer={answer} />}
      {state.from && state.isUntouched && <p className="hint">{FROM[state.from]}</p>}
      <textarea
        rows={3}
        aria-label="Message"
        placeholder="What do you want done?"
        value={text}
        onChange={event => write(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            asked || submit()
          }
        }}
      />
      <div className="buttons">
        <button type="button" className="primary" disabled={asked !== null} onClick={() => submit()}>
          Send
        </button>
        {state.is !== 'idle' && (
          <button type="button" onClick={() => act(call('stop', { session }))}>
            Stop
          </button>
        )}
        <span className="hint" role="status">
          {STATES[state.is]}
        </span>
        <span className="space" />
        <select
          aria-label="When it asks for your approval"
          value={state.mode}
          onChange={event => act(call('mode', { session, mode: event.target.value as Mode }))}
        >
          {Object.entries(MODES).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Model"
          value={model ?? names[0].value}
          onChange={event => act(call('model', { session, model: event.target.value || null }))}
        >
          {names.map(({ value, name, about }) => (
            <option key={value} value={value}>
              {about ? `${name}: ${about}` : name}
            </option>
          ))}
        </select>
      </div>
    </footer>
  )
}

export const Chat = ({ shown, items, state, act }: Props) => {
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
  return (
    <main>
      <header>
        <h1>{state.name ?? 'New session'}</h1>
        {isChat && <span className={`kind ${state.from ?? 'hub'}`}>{KINDS[state.from ?? 'hub']} session</span>}
        <span className="hint">{isChat ? state.folder : state.about}</span>
      </header>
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
          <p className="empty">{isChat ? `A session in ${state.folder}` : 'This worker has not started.'}</p>
        )}
        {items.map(item => (
          <ItemView key={item.id} item={item} reply={reply} />
        ))}
      </div>
      {isChat && 'session' in shown ? (
        <Composer session={shown.session} state={state} act={act} />
      ) : (
        <footer>
          <p className="hint">
            You can watch this worker and stop it. To change something, write to the chat that started the task.
          </p>
          {state.is === 'working' && (
            <button type="button" onClick={() => act(call('stop', shown))}>
              Stop
            </button>
          )}
        </footer>
      )}
    </main>
  )
}
