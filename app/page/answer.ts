// What Agent Hub finds out about a project only while its page is open.
import { useCallback, useEffect, useRef, useState } from 'react'

import { call } from './api.ts'

const AGAIN = 60 * 1000
/** The last answers, which are shown at once when the owner comes back to a page. */
const known = new Map<string, unknown>()

type Lists = { lists?: { id: string; problem: string | null }[] }

/** A new answer, with what was known of each list that cannot be read now. */
const withKnown = <T extends Lists>(now: T, before: T | undefined): T => {
  const lists = now.lists?.map(one => {
    const old = one.problem ? before?.lists?.find(({ id }) => id === one.id) : undefined
    return old ? { ...old, problem: one.problem } : one
  })
  return lists ? { ...now, lists } : now
}

/**
 * Ask now, every minute, and when the owner comes back to the window, for example from GitHub. Nothing is
 * asked while the window is hidden. `again` forgets the answer and asks at once.
 */
export const useAnswer = <T extends Lists | object>(action: string, project: string) => {
  const key = `${action} ${project}`
  const [answer, setAnswer] = useState(() => known.get(key) as T | undefined)
  const [problem, setProblem] = useState<string | null>(null)
  const turn = useRef(0) // an answer that was overtaken does not count
  const ask = useCallback(async () => {
    if (document.visibilityState === 'hidden') {
      return
    }
    const own = ++turn.current
    try {
      const given = await call<T>(action, { project })
      if (own === turn.current) {
        const whole = withKnown(given, known.get(key) as T | undefined)
        known.set(key, whole)
        setAnswer(whole)
        setProblem(null)
      }
    } catch (error) {
      own === turn.current && setProblem((error as Error).message)
    }
  }, [action, project, key])
  useEffect(() => {
    ask()
    const timer = setInterval(ask, AGAIN)
    window.addEventListener('focus', ask)
    return () => {
      turn.current++
      clearInterval(timer)
      window.removeEventListener('focus', ask)
    }
  }, [ask])
  const again = () => {
    turn.current++
    known.delete(key)
    setAnswer(undefined)
    setProblem(null)
    return ask()
  }
  return { answer, problem, again }
}
