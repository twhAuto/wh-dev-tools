// What Agent Hub finds out about a project only while its page is open.
import { useCallback, useEffect, useRef, useState } from 'react'

import { call } from './api.ts'

const AGAIN = 60 * 1000
/** The last answers, which are shown at once when the owner comes back to a page. */
const known = new Map<string, unknown>()

/**
 * Ask now, every minute, and when the owner comes back to the window, for example from GitHub. Nothing is
 * asked while the window is hidden. `put` shows an answer that came in another way.
 */
export const useAnswer = <T extends object>(action: string, project: string) => {
  const key = `${action} ${project}`
  const [answer, setAnswer] = useState(() => known.get(key) as T | undefined)
  const [problem, setProblem] = useState<string | null>(null)
  const turn = useRef(0) // an answer that was overtaken does not count
  const put = useCallback(
    (given: T) => {
      turn.current++
      known.set(key, given)
      setAnswer(given)
      setProblem(null)
    },
    [key],
  )
  useEffect(() => {
    const ask = async () => {
      if (document.visibilityState === 'hidden') {
        return
      }
      const own = ++turn.current
      try {
        const given = await call<T>(action, { project })
        own === turn.current && put(given)
      } catch (error) {
        own === turn.current && setProblem((error as Error).message)
      }
    }
    ask()
    const timer = setInterval(ask, AGAIN)
    window.addEventListener('focus', ask)
    return () => {
      turn.current++
      clearInterval(timer)
      window.removeEventListener('focus', ask)
    }
  }, [action, project, put])
  return { answer, problem, put }
}
