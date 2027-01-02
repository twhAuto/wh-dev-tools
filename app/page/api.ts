// How the page talks to Agent Hub. The key stays in this window, and is gone when it is closed.
import type { Event } from '../shared/types.ts'

const KEY = 'agent-hub-key'
const AGAIN = 1000

/**
 * What the middle shows, or null for the overview. A project shows its files when there is a `file`, which is
 * empty until one is open.
 */
export type Shown =
  { project: string; file?: string } | { session: string; helper?: string } | { run: string; part: string }

/** Agent Hub does not know this window, for example because it was started again. */
export class NoKey extends Error {}

let entering: Promise<void> | null = null

/** Exchange the code in the address for the key. The code works once, so it leaves the address. */
const enter = async () => {
  const code = location.hash.slice(1)
  if (!code) {
    return
  }
  history.replaceState(null, '', '/')
  const reply = await fetch('/api/enter', { method: 'POST', body: JSON.stringify({ code }) })
  if (reply.ok) {
    sessionStorage.setItem(KEY, (await reply.json()).key)
  }
}

const ask = async (path: string, options: RequestInit = {}) => {
  entering ??= enter()
  await entering
  const key = sessionStorage.getItem(KEY)
  const reply = key ? await fetch(path, { ...options, headers: { Authorization: `Bearer ${key}` } }) : null
  if (!reply || reply.status === 401) {
    throw new NoKey('Agent Hub does not know this window.')
  }
  return reply
}

/** Ask Agent Hub to do something. What went wrong comes as an error with its words. */
export const call = async <T = object>(action: string, body: object = {}): Promise<T> => {
  const reply = await ask(`/api/${action}`, { method: 'POST', body: JSON.stringify(body) })
  const said = await reply.json()
  if (!reply.ok) {
    throw new Error(said.error)
  }
  return said
}

/** Follow what happens, and connect again when the connection breaks. Returns how to stop. */
export const follow = (shown: Shown | null, heard: (event: Event) => void, lost: (error: Error) => void) => {
  const end = new AbortController()
  const read = async () => {
    const reply = await ask(`/api/events?${new URLSearchParams(shown ?? {})}`, { signal: end.signal })
    const reader = reply.body!.pipeThrough(new TextDecoderStream()).getReader()
    let rest: string[] = [] // the pieces of a line, which can be many when a chat has pictures
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      const [first, ...lines] = part.value.split('\n')
      rest.push(first)
      if (lines.length > 0) {
        const whole = [rest.join(''), ...lines]
        rest = [whole.pop()!]
        whole.forEach(line => heard(JSON.parse(line)))
      }
    }
    throw new Error('Agent Hub has ended.')
  }
  const go = () => {
    read().catch(error => {
      if (!end.signal.aborted) {
        lost(error)
        if (!(error instanceof NoKey)) {
          setTimeout(() => !end.signal.aborted && go(), AGAIN)
        }
      }
    })
  }
  go()
  return () => end.abort()
}
