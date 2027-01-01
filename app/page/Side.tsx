// The right side: the workers, and what the session keeps in its folder.
import type { Files, Run } from '../shared/types.ts'
import type { Shown } from './api.ts'
import { Markdown } from './Markdown.tsx'

const SIGNS: Record<string, string> = { waiting: '·', working: '…', passed: '✓', failed: '✗' }

const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`)

type Props = {
  files: Files | null
  runs: Run[]
  shown: Shown | null
  show: (shown: Shown) => void
  openFile: (href: string) => void
}

export const Side = ({ files, runs, shown, show, openFile }: Props) => (
  <aside aria-label="Beside the chat">
    {files && (
      <section>
        <h2>Notes</h2>
        {files.notes ? (
          <Markdown text={files.notes} />
        ) : (
          <p className="hint">The agent writes here what it has to remember for later.</p>
        )}
      </section>
    )}
    {files && files.files.length > 0 && (
      <section>
        <h2>Files of this session</h2>
        {files.files.map(({ name, size: bytes }) => (
          <button type="button" className="row" key={name} onClick={() => openFile(`${files.folder}/${name}`)}>
            <span className="name">{name}</span>
            <span className="hint">{size(bytes)}</span>
          </button>
        ))}
      </section>
    )}
    <section>
      <h2>Workers</h2>
      {runs.length === 0 && <p className="hint">The agents of a split task are shown here.</p>}
      {runs.map(run => (
        <details key={run.name} open={run.isRunning}>
          <summary title={run.reason}>
            <span className="name">{run.title}</span>
            <span className="hint">{run.state}</span>
          </summary>
          {run.parts.map(part => (
            <button
              type="button"
              className="row"
              key={part.name}
              title={part.reason || part.about}
              aria-current={shown !== null && 'run' in shown && shown.run === run.name && shown.part === part.name}
              onClick={() => show({ run: run.name, part: part.name })}
            >
              <span className="sign">{SIGNS[part.state] ?? '–'}</span>
              <span className="name">{part.name}</span>
              <span className="hint">{part.about}</span>
            </button>
          ))}
        </details>
      ))}
    </section>
  </aside>
)
