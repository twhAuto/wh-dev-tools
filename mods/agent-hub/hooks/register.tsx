import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Hub, Pick, Project, Session } from '../types'
import { off, picked, rules } from './words'

const PANE = 'agent-hub'
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

const START: Hub = {
  isOn: false,
  projects: [],
  problem: null,
  pick: null,
  knowsRules: false,
  knowsPick: false,
}
const hub = atom({ plugin: 'agent-hub', key: 'hub' } as const, START, { shape: 'hub-1' })

const change = ($: EngineInterface, part: Partial<Hub>) =>
  update($, hub, now => ({ ...now, ...part }))

/** The folder of wh-dev-tools, which holds this mod and the tools of the hub. */
const home = ($: EngineInterface) => $.plugin.root.replace(/\/mods\/agent-hub\/?$/, '')

const refresh = async ($: EngineInterface) => {
  try {
    const list = await $.process.run(['python3', `${home($)}/scripts/hub/list-sessions.py`])

    if (list.exitCode !== 0) {
      throw new Error(list.stderr.trim().split('\n').at(-1) || 'the script failed')
    }

    await change($, { projects: JSON.parse(list.stdout).projects, problem: null })
  } catch (error) {
    await change($, { problem: error instanceof Error ? error.message : String(error) })
  }
}

const open = async ($: EngineInterface, session: Session) => {
  const link = `vscode://anthropic.claude-code/open?session=${session.id}`

  try {
    const code = await $.process.run(['code', '--openExternal', link])

    if (code.exitCode !== 0) {
      throw new Error(code.stderr)
    }
  } catch {
    $.ui.toast(`VS Code did not open it. In a terminal: claude --resume ${session.id}`)
  }
}

const age = (now: number, last: number) => {
  const minutes = Math.max(0, Math.round(now / 60_000 - last / 60))

  if (minutes < 60) {
    return `${minutes} min ago`
  }

  return minutes < 48 * 60 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`
}

const isSame = (one: Pick | null, other: Pick | null) =>
  one?.project.folder === other?.project.folder && one?.session?.id === other?.session?.id

const nameOf = (pick: Pick) =>
  pick.session === null ? pick.project.name : (pick.session.name ?? 'a session without a name')

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'hub',
      description: 'Lead work across your projects: pick a project or session beside the chat',
      argumentHint: '[off]',
    })

    return next(e)
  })

  on('command.run', { command: 'hub' }, async ($, e) => {
    if (e.args.trim() === 'off') {
      await change($, START)
      await $.ui.close({ id: PANE })

      return { text: 'Agent Hub is off in this chat.', context: [off] }
    }

    await change($, { isOn: true, knowsRules: true })
    await $.ui.open({ id: PANE, title: 'Agent Hub' })
    await refresh($)

    return {
      text: 'Agent Hub is on. Pick a project or a session in the panel, then say what you want done.',
      context: [rules(home($))],
    }
  })

  on('prompt.submit', async ($, e, next) => {
    const now = await read($, hub)

    if (!now.isOn || e.command || e.isMeta) {
      return next(e)
    }

    const news = [
      ...(now.knowsRules ? [] : [rules(home($))]),
      ...(now.knowsPick || now.pick === null ? [] : [picked(now.pick)]),
    ]

    if (news.length === 0) {
      return next(e)
    }

    const entered = await next({ ...e, context: [...(e.context ?? []), ...news] })

    if (!('drop' in entered)) {
      // The owner may have picked something else while the message was on its way.
      await update($, hub, then => ({
        ...then,
        knowsRules: true,
        knowsPick: then.knowsPick || isSame(then.pick, now.pick),
      }))
    }

    return entered
  })

  // A summary takes the place of the chat, and the rules may not be in it.
  on('session.compact', async ($, e, next) => {
    const done = await next(e)

    // One made ahead of time takes no place yet, and a helper has a chat of its own.
    if (done.messages && e.agentId === undefined && e.trigger !== 'precompute') {
      await change($, { knowsRules: false, knowsPick: false })
    }

    return done
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await change($, { knowsRules: false, knowsPick: false })
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && (await read($, hub)).isOn) {
      await refresh($)
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const { projects, problem, pick } = await read($, hub)
    const now = await $.clock.now()
    const self = await $.session.id()
    const choose = (project: Project, session: Session | null) =>
      change($, { pick: { project, session }, knowsPick: false })
    const project = pick && (projects.find(one => one.folder === pick.project.folder) ?? pick.project)

    const sessionRow = (within: Project, session: Session) => {
      const isSelf = session.id === self
      const isOpenable =
        e.surface === 'vscode' && session.agent === 'claude' && SESSION_ID.test(session.id)
      const state = isSelf ? 'this chat' : session.in_use ? 'in use now' : age(now, session.last)

      return (
        <Box key={session.id} justifyContent="space-between" alignItems="center" gap="sm">
          <Box flexDirection="column" flexShrink={1}>
            <Text bold={pick?.session?.id === session.id}>{session.name ?? 'No name'}</Text>
            <Text dimColor size="caption">
              {session.agent === 'claude' ? 'Claude' : 'Codex'}, {state}
            </Text>
          </Box>
          {!isSelf && !session.in_use && (
            <Box gap="sm" flexShrink={0}>
              <Button
                key={`go-on-${session.id}`}
                label="Go on here"
                onPress={() => choose(within, session)}
              />
              {isOpenable && (
                <Button key={`open-${session.id}`} label="Open" onPress={() => open($, session)} />
              )}
            </Box>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap="md">
        <Box justifyContent="space-between" alignItems="center" gap="sm">
          <Text bold>{pick ? `Working on: ${nameOf(pick)}` : 'What do you want to work on?'}</Text>
          <Button key="refresh" label="Refresh" onPress={() => refresh($)} />
        </Box>
        {problem !== null && <Text color="error">The list could not be read: {problem}</Text>}
        {project && (
          <Box flexDirection="column" gap="sm">
            <Box gap="sm">
              <Button
                key="back"
                label="All projects"
                onPress={() => change($, { pick: null, knowsPick: false })}
              />
              {pick?.session && (
                <Button
                  key="whole-project"
                  label={`New work in ${project.name}`}
                  onPress={() => choose(project, null)}
                />
              )}
            </Box>
            <Text dimColor>Say what you want done, or go on with an earlier session:</Text>
            {project.sessions.length === 0 && <Text dimColor>No sessions in the last 30 days.</Text>}
            {project.sessions.map(session => sessionRow(project, session))}
          </Box>
        )}
        {!project && (
          <Box flexDirection="column" gap="sm">
            {projects.map(one => (
              <Box key={one.folder} justifyContent="space-between" alignItems="center" gap="sm">
                <Button key={`project-${one.folder}`} label={one.name} onPress={() => choose(one, null)} />
                <Text dimColor size="caption">
                  {age(now, one.last)}
                </Text>
              </Box>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
