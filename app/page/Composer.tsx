// Where the owner writes: the message with its files, who answers it, and how often that one asks.
import { useCallback, useEffect, useRef, useState } from 'react'

import { MODES, MODE_NAMES } from '../shared/modes.ts'
import type { Ask, ChatState, HubState, Mode } from '../shared/types.ts'
import { call } from './api.ts'
import {
  type Attachment,
  copied,
  draftOf,
  isReading,
  keepFiles,
  keepReading,
  keepText,
  moveDraft,
  read,
  whenRead,
} from './attachments.ts'
import { NAMES } from './Mark.tsx'
import { Choice, Menu } from './Menu.tsx'
import { ModelMenu } from './ModelMenu.tsx'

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

/** What the owner should know before the first message. */
const first = ({ agent, from, goesOn, isCopy }: ChatState) => {
  if (from) {
    return FROM[from]
  }
  if (!goesOn) {
    return null
  }
  const old = `what was said in the earlier session with ${NAMES[goesOn]}. That session stays as it is.`
  return isCopy ? `This new session starts with all of ${old}` : `${NAMES[agent]} first reads ${old}`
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

type Props = {
  session: string
  state: ChatState
  hub: HubState
  act: (doing: Promise<unknown>) => void
  /** Go on in another session. Nothing leads back when it took the place of this one. */
  move: (session: string, isInstead: boolean) => void
  showTools: () => void
}

export const Composer = ({ session, state, hub, act, move, showTools }: Props) => {
  const [text, setText] = useState(() => draftOf(session).text)
  const [files, setFiles] = useState(() => draftOf(session).files)
  const [isWaiting, setWaiting] = useState(() => isReading(session)) // for files that are not attached yet
  const [asked, setAsked] = useState<{ ask: Ask; said: object } | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const write = (value: string) => {
    setText(value)
    keepText(session, value)
  }
  const keep = useCallback(
    (change: (before: Attachment[]) => Attachment[]) => {
      keepFiles(session, change(draftOf(session).files))
      setFiles(draftOf(session).files)
    },
    [session],
  )
  const add = useCallback(
    (added: File[]) => {
      const reading = async () => {
        const all = await Promise.allSettled(added.map(read))
        // Those that can be read are added, also when another one cannot.
        keep(before => [...before, ...all.flatMap(one => (one.status === 'fulfilled' ? [one.value] : []))])
        const failed = all.find(one => one.status === 'rejected')
        if (failed) {
          throw failed.reason
        }
      }
      const doing = reading()
      keepReading(session, doing)
      setWaiting(true)
      act(doing)
    },
    [act, keep, session],
  )
  useEffect(() => {
    if (isWaiting) {
      whenRead(session).then(() => {
        // They can have been read for this session before it was opened, or for one that it replaces.
        const draft = draftOf(session)
        setText(draft.text)
        setFiles(draft.files)
        setWaiting(false)
      })
    }
  }, [isWaiting, session])
  useEffect(() => {
    // In the whole window, because a browser would open a file that is dropped beside the field.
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
  const send = async (message: string, sent: Attachment[], said: object) => {
    // What was not sent goes back, also when another session is shown by now.
    const back = () => {
      write([message, draftOf(session).text].filter(Boolean).join('\n'))
      keep(before => [...sent, ...before])
    }
    const pictures = sent.flatMap(one => ('picture' in one ? [one.picture] : []))
    const others = sent.filter(one => 'data' in one)
    try {
      const reply = await call<Partial<Ask>>('send', {
        ...{ session, text: message, ...(pictures.length > 0 && { pictures }) },
        ...(others.length > 0 && { files: others }),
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
    if (!isWaiting && (message || files.length > 0)) {
      write('')
      keep(() => [])
      act(send(message, files, said))
    }
  }
  const answer = (isYes: boolean) => {
    const { ask, said } = asked!
    setAsked(null)
    if (isYes) {
      submit({ ...said, ...(ask.ask === 'trust' ? { trusts: ask.folder } : { goesOn: true }) })
    }
  }
  const choose = async (agent: ChatState['agent'], model: string | null) => {
    await whenRead(session) // the files go along
    const { session: next } = await call<{ session: string }>('model', { session, agent, model })
    if (next !== session) {
      await moveDraft(session, next)
      move(next, state.isUntouched)
    }
  }
  const { agent, mode } = state
  const hint = state.isUntouched && first(state)
  return (
    <footer>
      {asked && <Question ask={asked.ask} answer={answer} />}
      {hint && <p className="hint">{hint}</p>}
      {files.length > 0 && (
        <ul className="files" aria-label="Attached to this message">
          {files.map((one, number) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the same file can be there twice
            <li key={number}>
              {'picture' in one ? <img src={one.picture} alt={one.name} /> : <span className="file">{one.name}</span>}
              <button
                type="button"
                aria-label={`Remove ${one.name}`}
                title="Remove"
                onClick={() => keep(before => before.filter((_, other) => other !== number))}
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
        placeholder="What do you want done? You can paste files and pictures, or drop them here."
        value={text}
        onChange={event => write(event.target.value)}
        onPaste={event => {
          const pasted = copied(event.clipboardData)
          if (pasted.length > 0) {
            event.preventDefault()
            add(pasted)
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
        <button
          type="button"
          aria-label="Attach files"
          title="Attach files and pictures"
          onClick={() => picker.current?.click()}
        >
          +
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          aria-label="Files"
          onChange={event => {
            add([...(event.target.files ?? [])])
            event.target.value = '' // the same file can be picked again
          }}
        />
        <ModelMenu state={state} hub={hub} choose={(...choice) => act(choose(...choice))} showTools={showTools} />
        <span className="hint" role="status">
          {isWaiting ? 'Reading the files…' : STATES[state.is]}
        </span>
        <span className="space" />
        <Menu label="Mode" name={MODE_NAMES[mode]} title="How often it asks for your approval" isAtEnd>
          {close =>
            (Object.entries(MODES[agent]) as [Mode, string][]).map(([value, about]) => (
              <Choice
                key={value}
                name={MODE_NAMES[value]}
                about={about}
                isChosen={value === mode}
                choose={() => {
                  close()
                  act(call('mode', { session, mode: value }))
                }}
              />
            ))
          }
        </Menu>
        {state.is !== 'idle' && (
          <button type="button" onClick={() => act(call('stop', { session }))}>
            Stop
          </button>
        )}
        <button type="button" className="primary" disabled={asked !== null || isWaiting} onClick={() => submit()}>
          Send
        </button>
      </div>
    </footer>
  )
}
