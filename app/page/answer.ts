// What Agent Hub finds out about a project only while its page is open.
import { useCallback, useEffect, useRef, useState } from 'react'

import type { Listed } from '../shared/types.ts'
import { call } from './api.ts'

const AGAIN = 60 * 1000
/** The last answers, which are shown at once when the owner comes back to a page. */
const known = new Map<string, unknown>()
/** What each list held when it could be read. Several pages can show the same one. */
const contents = new Map<string, Pick<Listed<unknown>, 'open' | 'isAll'>>()
/** The questions without an answer so far. */
const asking = new Map<string, Promise<unknown>>()

/** An answer in which a list that cannot be read now holds what was known of it. */
const withKnown = <T extends { lists?: Listed<unknown>[] }>(action: string, answer: T): T => {
  const lists = answer.lists?.map(one => {
    const key = `${action} ${one.id}`
    if (!one.problem) {
      contents.set(key, { open: one.open, isAll: one.isAll })
    }
    return { ...one, ...contents.get(key) }
  })
  return lists ? { ...answer, lists } : answer
}

/** Ask, or wait for the answer to the same question. So slow answers do not pile up. */
const askOnce = <T extends object>(action: string, project: string, isNew: boolean) => {
  const key = `${action} ${project}`
  const before = asking.get(key) as Promise<T> | undefined
  if (before && !isNew) {
    return before
  }
  const now = call<T>(action, { project }).finally(() => asking.get(key) === now && asking.delete(key))
  asking.set(key, now)
  return now
}

/**
 * Ask now, every minute, and when the owner comes back to the window, for example from GitHub. Nothing is
 * asked while the window is hidden. `again` is for after a change: it forgets the answer and asks anew.
 */
export const useAnswer = <T extends object>(action: string, project: string) => {
  const key = `${action} ${project}`
  const [answer, setAnswer] = useState(() => known.get(key) as T | undefined)
  const [problem, setProblem] = useState<string | null>(null)
  const turn = useRef(0) // an answer that was overtaken does not count
  const ask = useCallback(
    async (isNew = false) => {
      if (document.visibilityState === 'hidden') {
        return
      }
      const own = ++turn.current
      try {
        const given = await askOnce<T>(action, project, isNew)
        if (own === turn.current) {
          const whole = withKnown(action, given)
          known.set(key, whole)
          setAnswer(whole)
          setProblem(null)
        }
      } catch (error) {
        own === turn.current && setProblem((error as Error).message)
      }
    },
    [action, project, key],
  )
  useEffect(() => {
    const askNow = () => {
      ask()
    }
    askNow()
    const timer = setInterval(askNow, AGAIN)
    window.addEventListener('focus', askNow)
    return () => {
      turn.current++
      clearInterval(timer)
      window.removeEventListener('focus', askNow)
    }
  }, [ask])
  const again = () => {
    turn.current++
    known.delete(key)
    setAnswer(undefined)
    setProblem(null)
    return ask(true)
  }
  return { answer, problem, again }
}
