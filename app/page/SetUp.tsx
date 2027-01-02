// What is shown in the place of something that a service would say.
import type { Service } from '../shared/types.ts'

export const SERVICES: Record<Service, string> = { github: 'GitHub', notion: 'Notion' }

export const SetUp = ({ service, showTools }: { service: Service; showTools: () => void }) => (
  <p className="hint">
    {SERVICES[service]} is not set up on this computer yet.{' '}
    <button type="button" onClick={showTools}>
      Set up {SERVICES[service]}
    </button>
  </p>
)
