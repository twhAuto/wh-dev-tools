// What happened in a chat: messages, tools, and the questions that the owner answers.
import { createContext, memo, useContext, useState } from 'react'

import { apart } from '../shared/attached.ts'
import { MODE_NAMES } from '../shared/modes.ts'
import type { Answer, Input, Item, Mode, Question, Rule } from '../shared/types.ts'
import { Markdown, OpenFile } from './Markdown.tsx'
import { Picture } from './Picture.tsx'

/** The sub-agents that are known, by the step that started each, and how to open them. */
export const Started = createContext(new Map<string, () => void>())

type Reply = (item: string, answer: Answer) => void
type Asked = Extract<Item, { request: string }>

const Lines = ({ sign, text }: { sign: '+' | '-'; text: string }) =>
  text.split('\n').map((line, number) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: lines have no other name, and never move
    <div key={number} className={sign === '+' ? 'added' : 'removed'}>
      {sign} {line}
    </div>
  ))

/** The pictures of a message or step. One in a file has the plain name of that, and the page asks for an address. */
const Pictures = ({ all, name }: { all: string[]; name: string }) =>
  all.map((one, number) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the pictures of a message or step never change
    <Picture key={number} from={one.startsWith('data:') ? one : encodeURI(one)} name={name} />
  ))

/** What the owner sent. */
const You = ({ text: message, pictures }: Extract<Item, { kind: 'you' }>) => {
  const open = useContext(OpenFile)
  const { text, files } = apart(message)
  return (
    <div className="you">
      {pictures && <Pictures all={pictures} name="From you" />}
      <div>{text}</div>
      {files.map(file => (
        <button type="button" className="file" key={file} title={file} onClick={() => open(encodeURI(file))}>
          {file.split('/').at(-1)}
        </button>
      ))}
    </div>
  )
}

type Edit = { old_string?: string; new_string?: string; replace_all?: boolean }
const Change = ({ old_string: before = '', new_string: after = '', replace_all: isAll }: Edit) => (
  <pre>
    {isAll && <div>Everywhere in the file:</div>}
    <Lines sign="-" text={before} />
    <Lines sign="+" text={after} />
  </pre>
)

type FileChange = { path: string; kind?: { type?: string; move_path?: string | null }; diff?: string }
/** A file that Codex changes. A new or deleted one comes as its text, and another one with a sign on each line. */
const Changed = ({ path, kind, diff = '' }: FileChange) => {
  const text = diff.replace(/\n$/, '')
  const sign = ({ add: '+', delete: '-' } as const)[kind?.type ?? '']
  return (
    <>
      <p className="file">
        {path}
        {kind?.type === 'delete' && ' (deleted)'}
        {kind?.move_path && ` → ${kind.move_path}`}
      </p>
      <pre>
        {sign ? (
          <Lines sign={sign} text={text} />
        ) : (
          text.split('\n').map((line, number) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines have no other name, and never move
            <div key={number} className={{ '+': 'added', '-': 'removed' }[line[0]]}>
              {line || ' '}
            </div>
          ))
        )}
      </pre>
    </>
  )
}

/** What a tool is about to do, in full, so that nobody approves something unseen. */
const Detail = ({ input }: { input: Input }) => {
  const { command, file_path: file, content, edits, description: _, ...rest } = input
  if (Array.isArray(input.changes)) {
    const { changes, ...more } = input
    return (
      <>
        {(changes as FileChange[]).map(change => (
          <Changed key={change.path} {...change} />
        ))}
        {Object.keys(more).length > 0 && <pre>{JSON.stringify(more, null, 2)}</pre>}
      </>
    )
  }
  if (command !== undefined) {
    return <pre>{String(command) + (Object.keys(rest).length ? `\n${JSON.stringify(rest, null, 2)}` : '')}</pre>
  }
  if (file !== undefined && (edits || input.new_string !== undefined)) {
    return (
      <>
        <p className="file">{String(file)}</p>
        {((edits as Edit[]) ?? [input as Edit]).map((edit, number) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the changes of one file have no other name
          <Change key={number} {...edit} />
        ))}
      </>
    )
  }
  if (file !== undefined && content !== undefined) {
    return (
      <>
        <p className="file">{String(file)}</p>
        <pre>
          <Lines sign="+" text={String(content)} />
        </pre>
      </>
    )
  }
  return <pre>{JSON.stringify(input, null, 2)}</pre>
}

/** What "Allow for this chat" covers. */
const covers = (always: Rule[]) =>
  always
    .map(({ rules, mode, directories, type }) => {
      if (rules) {
        return rules.map(({ toolName, ruleContent: of }) => (of ? `${toolName}(${of})` : toolName)).join(', ')
      }
      return mode
        ? `mode: ${MODE_NAMES[mode as Mode] ?? mode}`
        : directories
          ? `folder ${directories.join(', ')}`
          : type
    })
    .join('; ')

const Answered = ({ answer, tool, about }: Asked) => {
  const allowed = answer?.always ? 'Allowed for this chat' : 'Allowed'
  const said = !answer ? 'No longer needed' : answer.allow ? allowed : 'Not allowed'
  return (
    <p className="hint">
      {said}: {tool} {about}
      {answer?.message && ` (${answer.message})`}
    </p>
  )
}

const Approval = ({ item, reply }: { item: Asked; reply: Reply }) => {
  const [why, setWhy] = useState('')
  const isPlan = item.kind === 'plan'
  if (!item.isOpen && !isPlan) {
    return <Answered {...item} /> // the line of the tool shows the details
  }
  const refuse = () => reply(item.id, { allow: false, message: why.trim() })
  return (
    <section className={item.isOpen ? 'card open' : 'card'}>
      <h4>{isPlan ? 'The plan' : `May I use ${item.tool}?`}</h4>
      {!isPlan && item.about && item.about !== item.input.file_path && <p>{item.about}</p>}
      {item.reason && <p className="hint">{item.reason}</p>}
      {isPlan ? <Markdown text={String(item.input.plan ?? '')} /> : <Detail input={item.input} />}
      {item.isOpen ? (
        <div className="buttons">
          <button type="button" className="primary" onClick={() => reply(item.id, { allow: true })}>
            {isPlan ? 'Start' : 'Allow'}
          </button>
          {!isPlan && item.always.length > 0 && (
            <button type="button" onClick={() => reply(item.id, { allow: true, always: true })}>
              Allow for this chat: {covers(item.always)}
            </button>
          )}
          <button type="button" onClick={refuse}>
            {isPlan ? 'Change it' : 'Do not allow'}
          </button>
          <input
            type="text"
            aria-label="Reason"
            placeholder={isPlan ? 'What should change?' : 'Say why, or what to do instead'}
            value={why}
            onChange={event => setWhy(event.target.value)}
            onKeyDown={event => event.key === 'Enter' && !event.nativeEvent.isComposing && refuse()}
          />
        </div>
      ) : (
        <p className="hint">{item.answer?.allow ? 'Started.' : 'Not started.'}</p>
      )}
    </section>
  )
}

type Choice = { chosen: string[]; own: string }
const said = ({ chosen, own }: Choice) => [...chosen, own.trim()].filter(Boolean).join(', ')

const Field = ({
  id,
  question,
  value,
  change,
}: {
  id: string
  question: Question
  value: Choice
  change: (to: Choice) => void
}) => {
  const isMany = question.multiSelect ?? false
  const press = (label: string, isOn: boolean) => {
    if (isMany) {
      change({ ...value, chosen: isOn ? [...value.chosen, label] : value.chosen.filter(one => one !== label) })
    } else {
      change({ chosen: [label], own: '' }) // one answer: a choice or an own one
    }
  }
  return (
    <fieldset>
      <legend>{question.question}</legend>
      {question.options.map(({ label, description }) => (
        <label key={label}>
          <input
            type={isMany ? 'checkbox' : 'radio'}
            name={id}
            checked={value.chosen.includes(label)}
            onChange={event => press(label, event.target.checked)}
          />
          <span>
            <strong>{label}</strong> {description}
          </span>
        </label>
      ))}
      <input
        type="text"
        aria-label="Something else"
        placeholder="Something else"
        value={value.own}
        onChange={event => change({ chosen: isMany ? value.chosen : [], own: event.target.value })}
      />
    </fieldset>
  )
}

const Questions = ({ item, reply }: { item: Asked; reply: Reply }) => {
  const questions = item.input.questions as Question[]
  const [values, setValues] = useState<Choice[]>(questions.map(() => ({ chosen: [], own: '' })))
  const [isMissing, setMissing] = useState(false)
  if (!item.isOpen) {
    return (
      <section className="card">
        {questions.map(({ question }) => (
          <div key={question}>
            <strong>{question}</strong>
            <p className="hint">{item.answer?.answers?.[question] ?? 'Not answered.'}</p>
          </div>
        ))}
      </section>
    )
  }
  const send = () => {
    setMissing(values.some(value => !said(value)))
    if (values.every(said)) {
      const answers = Object.fromEntries(questions.map(({ question }, number) => [question, said(values[number])]))
      reply(item.id, { allow: true, answers })
    }
  }
  return (
    <section className="card open">
      {questions.map((question, number) => (
        <Field
          key={question.question}
          id={`${item.id}-${number}`}
          question={question}
          value={values[number]}
          change={to => setValues(values.with(number, to))}
        />
      ))}
      <div className="buttons">
        <button type="button" className="primary" onClick={send}>
          Send answer
        </button>
        <button
          type="button"
          onClick={() => reply(item.id, { allow: false, message: 'The user skipped this question.' })}
        >
          Skip
        </button>
        <span className="hint" role="status">
          {isMissing && 'Please answer every question.'}
        </span>
      </div>
    </section>
  )
}

const SIGNS = { running: '…', done: '✓', failed: '✗', stopped: '–' }
const ToolLine = ({ item }: { item: Extract<Item, { kind: 'tool' }> }) => {
  const [isOpen, setOpen] = useState(false)
  const watch = useContext(Started).get(item.id)
  const line = (
    <details className={`tool ${item.state}`} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="sign" title={item.state}>
          {SIGNS[item.state]}
        </span>
        <strong>{item.tool}</strong> {item.about}
      </summary>
      {isOpen && <Detail input={item.input} />}
      {isOpen && item.result && <pre>{item.result}</pre>}
    </details>
  )
  return (
    <>
      {watch ? (
        <div className="started claude">
          {line}
          <button type="button" onClick={watch}>
            Open
          </button>
        </div>
      ) : (
        line
      )}
      {item.pictures && (
        <div className="pictures">
          <Pictures all={item.pictures} name={`${item.tool} ${item.about}`.trim()} />
        </div>
      )}
    </>
  )
}

export const ItemView = memo(({ item, reply }: { item: Item; reply: Reply }) => {
  switch (item.kind) {
    case 'you':
      return <You {...item} />
    case 'text':
      return <Markdown text={item.text} />
    case 'note':
      return (
        <p className={item.isError ? 'note error' : 'note'} role={item.isError ? 'alert' : 'status'}>
          {item.text}
        </p>
      )
    case 'tool':
      return <ToolLine item={item} />
    case 'question':
      return <Questions item={item} reply={reply} />
    default:
      return <Approval item={item} reply={reply} />
  }
})
