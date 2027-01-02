// The name of an agent with its colour. The colour never stands alone.
import type { Tool } from '../shared/types.ts'

export type Provider = Tool['id']
const NAMES: Record<Provider, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', grok: 'Grok' }
export const PROVIDERS = Object.keys(NAMES) as Provider[]

/** `of` is an agent, or Agent Hub itself. */
export const Mark = ({ of, name }: { of: Provider | 'hub'; name?: string }) => (
  <span className={`mark ${of}`}>{name ?? (of === 'hub' ? 'Agent Hub' : NAMES[of])}</span>
)
