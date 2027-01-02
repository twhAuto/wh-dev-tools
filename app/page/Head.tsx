// The top of the middle: the way back to what was shown before, and what is shown now.
import { type ReactNode, createContext, useContext } from 'react'

/** Goes back. Null when there is nothing to go back to. */
export const Back = createContext<(() => void) | null>(null)

export const Head = ({ children }: { children?: ReactNode }) => {
  const back = useContext(Back)
  return (
    <header>
      <button
        type="button"
        aria-label="Back"
        title="Back (also with the back button of the mouse, or Alt+←)"
        disabled={!back}
        onClick={() => back?.()}
      >
        ←
      </button>
      <div className="title">{children}</div>
    </header>
  )
}
