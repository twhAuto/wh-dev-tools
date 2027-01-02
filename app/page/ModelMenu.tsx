// Who answers in a session. In one of Agent Hub that can be any agent, each with a tab of its own.
import { useState } from 'react'

import type { Agent, ChatState, HubState } from '../shared/types.ts'
import { Mark, NAMES, PROVIDERS } from './Mark.tsx'
import { Choice, Menu } from './Menu.tsx'

type Props = {
  state: ChatState
  hub: HubState
  choose: (agent: Agent, model: string | null) => void
  showTools: () => void
}

const Models = ({ state, hub, choose, showTools }: Props) => {
  const { agent, from, goesOn, isUntouched, model } = state
  const [shown, setShown] = useState(agent)
  const tool = (id: Agent) => hub.tools.find(one => one.id === id)
  const used = (id: Agent) => {
    const all = hub.usage.filter(one => one.agent === tool(id)?.name).map(one => one.used)
    return all.length > 0 ? `${Math.round(Math.max(...all))}% used` : ''
  }
  const { version = '', isBusy, isSignedIn } = tool(shown) ?? {}
  const missing = isBusy ? null : !version && tool(shown) ? 'installed' : isSignedIn === false ? 'signed in' : null
  const isOwn = shown === agent
  const named = isOwn && state.models.length > 0 ? state.models : (hub.models[shown] ?? [])
  // A session can go on with a model that is no longer offered. Until one is chosen, its agent decides.
  const hasDefault = named.some(({ value }) => value === 'default')
  const chosen = isOwn ? (model ?? (hasDefault ? 'default' : '')) : null
  const isListed = chosen === null ? hasDefault : named.some(({ value }) => value === chosen)
  const models = isListed ? named : [{ value: chosen ?? '', name: chosen || 'Default model', about: '' }, ...named]
  return (
    <>
      {!from && (
        <div className="tabs" role="tablist" aria-label="Agents">
          {PROVIDERS.map(id => (
            <button
              key={id}
              type="button"
              role="tab"
              className={id}
              aria-selected={id === shown}
              onClick={() => setShown(id)}
            >
              <Mark of={id} />
              <span className="hint">{used(id)}</span>
            </button>
          ))}
        </div>
      )}
      {missing ? (
        <p>
          {NAMES[shown]} is not {missing}.{' '}
          <button type="button" className="link" onClick={showTools}>
            Agents and limits
          </button>
        </p>
      ) : (
        <>
          {!isOwn && !isUntouched && (
            <p className="hint">
              {NAMES[shown]} goes on in a new session, which starts with what was said here. This one stays as it is.
            </p>
          )}
          {!isOwn && isUntouched && goesOn && goesOn !== shown && (
            <p className="hint">
              {NAMES[shown]} reads first what was said in the session with {NAMES[goesOn]}.
            </p>
          )}
          {models.map(({ value, name, about }) => (
            <Choice
              key={value}
              name={name}
              about={about}
              isChosen={value === chosen}
              choose={() => choose(shown, value || null)}
            />
          ))}
        </>
      )}
    </>
  )
}

export const ModelMenu = (props: Props) => {
  const { agent, model, models } = props.state
  const all = models.length > 0 ? models : (props.hub.models[agent] ?? [])
  const name = all.find(({ value }) => value === (model ?? 'default'))?.name ?? model ?? 'Default model'
  return (
    <Menu label="Model" name={<Mark of={agent} name={name} />} title="Who answers, from your next message on">
      {close => (
        <Models
          {...props}
          choose={(...choice) => {
            close()
            props.choose(...choice)
          }}
          showTools={() => {
            close()
            props.showTools()
          }}
        />
      )}
    </Menu>
  )
}
