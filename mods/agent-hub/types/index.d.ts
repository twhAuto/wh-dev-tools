/** One session of Claude Code or Codex, as scripts/hub/list-sessions.py prints it. */
export type Session = {
  agent: 'claude' | 'codex'
  id: string
  name: string | null
  folder: string
  log: string
  last: number
  in_use: boolean
}

export type Project = {
  name: string
  folder: string
  last: number
  sessions: Session[]
}

/** What the owner picked: a project, or a session to go on with. */
export type Pick = { project: Project; session: Session | null }

export type Hub = {
  isOn: boolean
  projects: Project[]
  /** Why the list could not be read. */
  problem: string | null
  pick: Pick | null
  /** Whether the assistant has read the rules since its memory was last cleared or shortened. */
  knowsRules: boolean
  /** The pick that the assistant goes by, as `keyOf` writes it. */
  told: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'agent-hub': { hub: Shaped<Hub> }
  }
}
