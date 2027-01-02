// The middle of the window: a chat, or what a worker or sub-agent does.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { Answer, Ask, ChatState, Item, Mode, ShownState, WorkerState } from '../shared/types.ts'
import { type Shown, call } from './api.ts'
import { CODEX_MODES, ItemView, MODES } from './Items.tsx'
import { KINDS } from './List.tsx'
import { Mark } from './Mark.tsx'
import { copied, readPicture } from './pictures.ts'
import { type Node, pathTo } from './tree.ts'

const STATES = {
  idle: '',
  working: 'Working…',
  background: 'A command is still running',
  waiting: 'Needs your answer',
}
const FROM = {
  claude:
    'Your message goes on in this same Claude Code session, which knows all that was said. For something new, start a session with + instead.',
  codex:
    'Your message goes on in this same Codex session, which knows all that was said. Codex answers, and it counts towards your Codex limits.',
}
const GOES_ON = {
  claude: 'This new session starts with all that was said in the Claude Code session, which stays as it is.',
  codex: 'This is a new session with Claude, which reads the log of the Codex session first. That one stays as it is.',
}
const LAYERS = { worker: 'Worker', helper: 'Sub-agent' }
const pictureDrafts = new Map<string, string[]>() // by session; too large for sessionStorage
const NEAR = 80 // pixels from the end that still count as the end

type Props = {
  shown: Shown
  items: Item[]
  state: ShownState
  tree: Node | null
  open: (node: Node) => void
  /** Go on with this session in a new one of Agent Hub. */
  continueHere: () => void
  act: (doing: Promise<unknown>) => void
}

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
          ? 'A chat uses the settings that are in its folder. They can run programs without asking you.'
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
  const [pictures, setPictures] = useState(() => pictureDrafts.get(session) ?? [])
  const [asked, setAsked] = useState<{ ask: Ask; said: object } | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const write = (value: string) => {
    setText(value)
    sessionStorage.setItem(draft, value)
  }
  const keep = useCallback(
    (change: (before: string[]) => string[]) => {
      pictureDrafts.set(session, change(pictureDrafts.get(session) ?? []))
      setPictures(pictureDrafts.get(session) ?? [])
    },
    [session],
  )
  const add = useCallback(
    (files: File[]) => {
      // Those that can be read are added, also when another one cannot.
      const reading = files.map(async file => {
        const picture = await readPicture(file)
        keep(before => [...before, picture])
      })
      act(Promise.all(reading))
    },
    [act, keep],
  )
  useEffect(() => {
    // In the whole window, because a browser would open a picture that is dropped beside the field.
    const over = (event: DragEvent) => event.preventDefault()
    const drop = (event: DragEvent) => {
      event.preventDefault()
      add([...(event.dataTransfer?.files ?? [])])
    }
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [add])
  const send = async (message: string, sent: string[], said: object) => {
    // What was not sent goes back, also when another session is shown by now.
    const back = () => {
      write([message, sessionStorage.getItem(draft)].filter(Boolean).join('\n'))
      keep(before => [...sent, ...before])
    }
    try {
      const reply = await call<Partial<Ask>>('send', {
        ...{ session, text: message, ...(sent.length > 0 && { pictures: sent }) },
        ...said,
      })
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
    if (message || pictures.length > 0) {
      write('')
      keep(() => [])
      act(send(message, pictures, said))
    }
  }
  const answer = (isYes: boolean) => {
    const { ask, said } = asked!
    setAsked(null)
    if (isYes) {
      submit({ ...said, ...(ask.ask === 'trust' ? { trusts: ask.folder } : { goesOn: true }) })
    }
  }
  const { models, model, agent, from, goesOn } = state
  const isCodex = agent === 'codex'
  // A Codex session goes on with the model that it had, also when that one is no longer offered.
  const first = isCodex ? (model ?? '') : 'default'
  const names = models.some(({ value }) => value === first)
    ? models
    : [{ value: isCodex ? first : '', name: (isCodex && first) || 'Default model', about: '' }, ...models]
  return (
    <footer>
      {asked && <Question ask={asked.ask} answer={answer} />}
      {state.isUntouched && from && <p className="hint">{FROM[from]}</p>}
      {state.isUntouched && goesOn && <p className="hint">{GOES_ON[goesOn]}</p>}
      {pictures.length > 0 && (
        <ul className="pictures" aria-label="Pictures for this message">
          {pictures.map((picture, number) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the same picture can be there twice
            <li key={number}>
              <img src={picture} alt={`Number ${number + 1}`} />
              <button
                type="button"
                aria-label={`Remove picture ${number + 1}`}
                title="Remove"
                onClick={() => keep(before => before.filter((_, one) => one !== number))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        rows={3}
        aria-label="Message"
        placeholder="What do you want done? You can paste pictures or drop them here."
        value={text}
        onChange={event => write(event.target.value)}
        onPaste={event => {
          const files = copied(event.clipboardData)
          if (files.length > 0) {
            event.preventDefault()
            add(files)
          }
        }}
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
        <button type="button" onClick={() => picker.current?.click()}>
          Add picture
        </button>
        <input
          ref={picker}
          type="file"
          accept="image/*"
          multiple
          hidden
          aria-label="Pictures"
          onChange={event => {
            add([...(event.target.files ?? [])])
            event.target.value = '' // the same file can be picked again
          }}
        />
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
          title={isCodex ? 'For your next message' : undefined}
          value={state.mode}
          onChange={event => act(call('mode', { session, mode: event.target.value as Mode }))}
        >
          {Object.entries(isCodex ? CODEX_MODES : MODES).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Model"
          title={isCodex ? 'For your next message' : undefined}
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

export const Chat = ({ shown, items, state, tree, open, continueHere, act }: Props) => {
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
  return (
    <main className={from ?? (state as WorkerState).agent}>
      <header>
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
        <h1>{state.name ?? 'New session'}</h1>
        {from && <Mark of={from} name={`${KINDS[from]} session`} />}
        {!isChat && <Mark of={state.agent} />}
        <span className="hint">{isChat ? state.folder : `${LAYERS[state.kind]} · ${state.about}`}</span>
        {isChat && state.from && (
          <>
            <span className="space" />
            <button
              type="button"
              title={`Start a new session with Claude that knows what was said here. This ${KINDS[state.from]} session stays as it is.`}
              onClick={continueHere}
            >
              Continue as Agent Hub session
            </button>
          </>
        )}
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
          <p className="empty">{isChat ? `A session in ${state.folder}` : 'It has not done anything yet.'}</p>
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
