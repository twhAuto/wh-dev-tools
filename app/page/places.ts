// What the window shows, kept in the history of the browser. So its back button works, also the one of a
// mouse, and a window that is loaded again shows the same.
import { useCallback, useEffect, useState } from 'react'

import type { Shown } from './api.ts'

type Place = { shown: Shown | null; steps: number }

const here = (): Place => ({ shown: null, steps: 0, ...history.state })
const isSame = (one: Shown | null, other: Shown | null) => JSON.stringify(one) === JSON.stringify(other)

/** What is shown, and how to go to something else. To replace it leaves no way back to what is gone. */
export const usePlaces = () => {
  const [place, setPlace] = useState(here)
  const go = useCallback((shown: Shown | null, isInstead = false) => {
    const { shown: before, steps } = here()
    if (isInstead) {
      history.replaceState({ shown, steps }, '')
    } else if (!isSame(shown, before)) {
      history.pushState({ shown, steps: steps + 1 }, '')
    }
    setPlace(here())
  }, [])
  useEffect(() => {
    const moved = () => setPlace(here())
    window.addEventListener('popstate', moved)
    return () => window.removeEventListener('popstate', moved)
  }, [])
  return { ...place, go }
}
