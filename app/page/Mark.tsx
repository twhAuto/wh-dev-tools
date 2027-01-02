// The name of an agent with its colour. The colour never stands alone.
import type { Agent } from '../shared/types.ts'

export const NAMES: Record<Agent, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  grok: 'Grok',
}
export const PROVIDERS = Object.keys(NAMES) as Agent[]
export const isAgent = (id: string): id is Agent => Object.hasOwn(NAMES, id)

/** `of` is an agent, or Agent Hub itself. */
export const Mark = ({ of, name }: { of: Agent | 'hub'; name?: string }) => (
  <span className={`mark ${of}`}>{name ?? (of === 'hub' ? 'Agent Hub' : NAMES[of])}</span>
)
