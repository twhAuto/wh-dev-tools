// How often a session asks for approval. The agents do not know the same modes, nor mean quite the same.
import type { Agent, Mode } from './types.ts'

export const MODE_NAMES: Record<Mode, string> = {
  manual: 'Manual',
  acceptEdits: 'Accept edits',
  plan: 'Plan',
  auto: 'Auto',
}

export const MODES: Record<Agent, Partial<Record<Mode, string>>> = {
  claude: {
    manual: 'Asks before edits and most commands',
    acceptEdits: 'Edits and deletes project files without asking',
    plan: 'Explores and presents a plan before editing',
    auto: 'Runs what it judges lower-risk, blocks the rest, rarely asks',
  },
  codex: {
    manual: 'Asks before edits and most commands',
    auto: 'Works in the project without asking, and asks for the rest, such as the network',
  },
  antigravity: {
    manual: 'Asks before commands, and before edits if its own settings say so',
    acceptEdits: 'Edits project files without asking',
    plan: 'Plans carefully before it starts',
    auto: 'Edits and runs safe commands, and asks before what cannot be undone',
  },
  grok: {
    manual: 'Asks before edits and most commands',
    auto: 'Runs what it judges lower-risk, and blocks the rest or asks',
  },
}

/** The mode that was wanted, if the agent knows it, and else the one that asks most. */
export const modeFor = (agent: Agent, mode: Mode): Mode => (MODES[agent][mode] ? mode : 'manual')
