// A button that opens a list of choices above it, or below it.
import { type ReactNode, useEffect, useRef, useState } from 'react'

type Props = {
  label: string
  /** What is chosen now. */
  name: ReactNode
  title?: string
  isAtEnd?: boolean
  isBelow?: boolean
  children: (close: () => void) => ReactNode
}

export const Menu = ({ label, name, title, isAtEnd = false, isBelow = false, children }: Props) => {
  const [isOpen, setOpen] = useState(false)
  const all = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!isOpen) {
      return
    }
    const away = (event: Event) => all.current?.contains(event.target as Node) || setOpen(false)
    const pressed = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        button.current?.focus()
      }
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('focusin', away)
    document.addEventListener('keydown', pressed)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('focusin', away)
      document.removeEventListener('keydown', pressed)
    }
  }, [isOpen])
  const close = () => {
    setOpen(false)
    button.current?.focus()
  }
  return (
    <div ref={all} className={`menu${isAtEnd ? ' end' : ''}${isBelow ? ' below' : ''}`}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        title={title}
        onClick={() => setOpen(!isOpen)}
      >
        {name}
      </button>
      {isOpen && (
        <div className="panel" role="dialog" aria-label={label}>
          {children(close)}
        </div>
      )}
    </div>
  )
}

type Of = { name: string; about: string; isChosen: boolean; choose: () => void }

/** One line in a menu. */
export const Choice = ({ name, about, isChosen, choose }: Of) => (
  <button type="button" className="choice" aria-pressed={isChosen} onClick={choose}>
    <span>
      <strong>{name}</strong>
      {about && <span className="hint">{about}</span>}
    </span>
    <span className="sign">{isChosen && '✓'}</span>
  </button>
)
