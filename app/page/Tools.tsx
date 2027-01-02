// The agents on this computer, with the button that each one needs and what is used of its limits.
import { useEffect, useRef } from 'react'

import type { Tool, Usage } from '../shared/types.ts'
import { Limit } from './Limit.tsx'
import { Mark, isAgent } from './Mark.tsx'

const BUTTONS = { install: 'Install', 'sign in': 'Sign in', update: 'Update' }

const about = ({ version, newest, isSignedIn }: Tool) => {
  if (!version) {
    return 'not installed'
  }
  const signed = isSignedIn === null ? 'sign-in unknown' : isSignedIn ? 'signed in' : 'not signed in'
  return `version ${version}${newest && newest !== version ? `, newest ${newest}` : ''}, ${signed}`
}

type CardProps = { tool: Tool; usage: Usage[]; press: (id: string) => void }

const Card = ({ tool, usage, press }: CardProps) => (
  <section className="card">
    <div className="line">
      <strong>{isAgent(tool.id) ? <Mark of={tool.id} name={tool.name} /> : tool.name}</strong>
      <span className="hint">{tool.isBusy ? 'One moment…' : about(tool)}</span>
      {tool.next && (
        <button type="button" className="primary" disabled={tool.isBusy} onClick={() => press(tool.id)}>
          {BUTTONS[tool.next.does]}
        </button>
      )}
    </div>
    {tool.next && (
      <p className="hint">
        Runs <code>{tool.next.command}</code>
        {tool.next.does === 'sign in' && ' in a terminal window'}
      </p>
    )}
    {tool.id === 'github' && !tool.version && !tool.isBusy && (
      <p className="hint">
        Install its command <code>gh</code> as{' '}
        <a href="https://cli.github.com" target="_blank" rel="noopener noreferrer">
          cli.github.com
        </a>{' '}
        says.
      </p>
    )}
    {tool.said && <p className={tool.said.isError ? 'note error' : 'note'}>{tool.said.text}</p>}
    {usage
      .filter(({ agent }) => agent === tool.name)
      .map(one => (
        <Limit key={one.limit} usage={one} />
      ))}
  </section>
)

type Props = { tools: Tool[]; usage: Usage[]; press: (id: string) => void; look: () => void; close: () => void }

export const Tools = ({ tools, usage, press, look, close }: Props) => {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal?.(), [])
  const cards = (isShown: (tool: Tool) => boolean) =>
    tools.filter(isShown).map(tool => <Card key={tool.id} tool={tool} usage={usage} press={press} />)
  return (
    <dialog ref={dialog} onClose={close} aria-label="Agents">
      <h2>Agents on this computer</h2>
      {cards(({ id }) => isAgent(id))}
      <h2>For pull requests and tickets</h2>
      {cards(({ id }) => !isAgent(id))}
      <div className="buttons">
        <button type="button" onClick={look}>
          Look again
        </button>
        <button type="button" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
    </dialog>
  )
}
