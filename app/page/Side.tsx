// The right side: the open session with the agents it started, and what it keeps in its folder.
import type { Files } from '../shared/types.ts'
import type { Shown } from './api.ts'
import { NAMES } from './Mark.tsx'
import { Markdown } from './Markdown.tsx'
import type { Node } from './tree.ts'
import { Tree } from './Tree.tsx'

const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`)

type Props = {
  files: Files | null
  tree: Node | null
  shown: Shown
  open: (node: Node) => void
  openFile: (href: string) => void
}

export const Side = ({ files, tree, shown, open, openFile }: Props) => (
  <aside aria-label="Beside the chat">
    {tree && (
      <section aria-label="Agents">
        <h2>Agents</h2>
        <Tree key={tree.key} nodes={[tree]} shown={shown} open={open} />
        {tree.inside.length === 0 && (
          <p className="hint">
            The agents that this session starts are shown here.
            {tree.agent &&
              tree.agent !== 'claude' &&
              tree.agent !== 'hub' &&
              ` Helpers inside ${NAMES[tree.agent]} are only steps in the chat.`}
          </p>
        )}
      </section>
    )}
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
  </aside>
)
