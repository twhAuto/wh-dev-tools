// The files of a project: its folders on the left, and the open file on the right. They are only looked at.
import { useEffect, useMemo, useState } from 'react'

import type { Place } from '../shared/types.ts'
import { type Shown, call } from './api.ts'

const AGAIN = 3000

type Read = { place?: Place; problem?: string }

/** What is at a place, now and after each change, because agents change files all the time. */
const usePlace = (project: string, name: string) => {
  const [read, setRead] = useState<Read>({})
  useEffect(() => {
    let isHere = true
    let timer: ReturnType<typeof setTimeout>
    let version: string | undefined
    const look = async () => {
      if (document.visibilityState !== 'hidden') {
        try {
          const place = await call<Place>('read', { project, name, version })
          if (isHere && place.version !== version) {
            version = place.version
            setRead({ place })
          }
        } catch (error) {
          version = undefined
          isHere && setRead({ problem: (error as Error).message })
        }
      }
      if (isHere) {
        timer = setTimeout(look, AGAIN)
      }
    }
    setRead({})
    look()
    return () => {
      isHere = false
      clearTimeout(timer)
    }
  }, [project, name])
  return read
}

type OfFolder = { project: string; name: string; file: string; open: (file: string) => void }

const Entries = ({ name, file, open, ...rest }: OfFolder) => {
  const { place, problem } = usePlace(rest.project, name)
  if (problem) {
    return <p className="hint">{problem}</p>
  }
  const entries = place?.entries
  return (
    <ul>
      {entries?.map(one => {
        const whole = name ? `${name}/${one.name}` : one.name
        return (
          <li key={one.name}>
            {one.isFolder ? (
              <Folder {...rest} name={whole} file={file} open={open} />
            ) : (
              <button
                type="button"
                className="row"
                title={whole}
                aria-current={whole === file}
                onClick={() => open(whole)}
              >
                <span className="name">{one.name}</span>
              </button>
            )}
          </li>
        )
      })}
      {entries?.length === 0 && <li className="hint">This folder is empty.</li>}
      {place?.isAll === false && <li className="hint">There is more in this folder than is shown here.</li>}
    </ul>
  )
}

/** A folder, which is read only while it is open. That is so at first when the open file is in it. */
const Folder = (props: OfFolder) => {
  const { name, file } = props
  const [isOpen, setOpen] = useState<boolean | null>(null)
  const isShown = isOpen ?? file.startsWith(`${name}/`)
  return (
    <>
      <button type="button" className="row" title={name} aria-expanded={isShown} onClick={() => setOpen(!isShown)}>
        <span className="name">{name.slice(name.lastIndexOf('/') + 1)}</span>
      </button>
      {isShown && <Entries {...props} />}
    </>
  )
}

/** All numbers are one text and so is the file, because an element for each line would be slow. */
const Lines = ({ text }: { text: string }) => {
  const numbers = useMemo(() => {
    const count = text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
    return Array.from({ length: count }, (_, place) => place + 1).join('\n')
  }, [text])
  return (
    <div className="lines">
      <pre aria-hidden="true">{numbers}</pre>
      <pre>{text}</pre>
    </div>
  )
}

const File = ({ project, name, openInCode }: { project: string; name: string; openInCode: () => void }) => {
  const { place, problem } = usePlace(project, name)
  const { text, address, entries, problem: why = problem } = place ?? {}
  return (
    <section aria-label={name}>
      <div className="line">
        <strong className="name" title={name}>
          {name}
        </strong>
        <button type="button" onClick={openInCode}>
          Open in VS Code
        </button>
      </div>
      {why && <p className="hint">{why}</p>}
      {entries && <p className="hint">This is a folder now.</p>}
      {text === '' && <p className="hint">This file is empty.</p>}
      {text && <Lines text={text} />}
      {address && (
        <div className="image">
          <img src={address} alt={name} />
        </div>
      )}
    </section>
  )
}

type Props = {
  project: string
  /** The open file, or nothing. */
  file: string
  show: (shown: Shown) => void
  act: (doing: Promise<unknown>) => void
}

export const FilesOf = ({ project, file, show, act }: Props) => (
  <div className="browse">
    <nav aria-label="Files">
      <Entries project={project} name="" file={file} open={one => show({ project, file: one })} />
    </nav>
    {file ? (
      <File key={file} project={project} name={file} openInCode={() => act(call('file', { project, name: file }))} />
    ) : (
      <p className="empty">Open a file on the left to look at it.</p>
    )}
  </div>
)
