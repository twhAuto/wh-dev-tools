// The agents on this computer, with the button that each one needs.
import { useEffect, useRef } from 'react'

import type { Tool, Usage } from '../shared/types.ts'
import { Limit } from './Limit.tsx'

const BUTTONS = { install: 'Install', 'sign in': 'Sign in', update: 'Update' }

const about = ({ version, newest, isSignedIn }: Tool) => {
  if (!version) {
    return 'not installed'
  }
  const signed = isSignedIn === null ? 'sign-in unknown' : isSignedIn ? 'signed in' : 'not signed in'
  return `version ${version}${newest && newest !== version ? `, newest ${newest}` : ''}, ${signed}`
}

type Props = { tools: Tool[]; usage: Usage[]; press: (id: string) => void; look: () => void; close: () => void }

export const Tools = ({ tools, usage, press, look, close }: Props) => {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal?.(), [])
  return (
    <dialog ref={dialog} onClose={close} aria-label="Agents">
      <h2>Agents on this computer</h2>
      {tools.map(tool => (
        <section key={tool.id} className="card">
          <div className="line">
            <strong>{tool.name}</strong>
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
          {tool.said && <p className={tool.said.isError ? 'note error' : 'note'}>{tool.said.text}</p>}
        </section>
      ))}
      <h2>What is used of their limits</h2>
      {usage.map(one => (
        <Limit key={`${one.agent} ${one.limit}`} usage={one} />
      ))}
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
