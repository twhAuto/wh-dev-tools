import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { withFiles } from '../shared/attached.ts'
import type { ChatState, Event, Files, Helper, HubState, Item, Place, Pull, Row, Tool } from '../shared/types.ts'
import { App } from './App.tsx'

// Stands for Agent Hub: answers what the page asks, and says what happens.
let calls: { action: string; body: Record<string, unknown> }[]
let answers: Record<string, () => { status?: number; body: object }>
let say: (...events: Event[]) => Promise<void>
let streams: string[]
let breakOff: () => void

const KEY = 'agent-hub-key'
const row = (more: Partial<Row>): Row => ({
  ...{ id: null, log: null, from: null, agent: more.from ?? 'claude', name: 'Old', folder: '/tea' },
  ...{ last: Date.now() / 1000 - 7200, is: null, elsewhere: null, hasNews: false, helpers: [], ...more },
})
const HUB: HubState = {
  assistant: null,
  projects: [
    {
      ...{ name: 'tea', folder: '/tea', root: null, last: Date.now() / 1000, problem: null },
      sessions: [row({ id: 's1', name: 'Pot' }), row({ log: 'c1', from: 'codex', name: 'Cup' })],
    },
  ],
  ...{ others: [], suggested: [], problem: null },
  runs: [
    {
      ...{ name: 'run-1', title: 'AH-5: tea', session: null, state: 'at work', reason: '', isRunning: true },
      parts: [{ name: 'pot', agent: 'claude', state: 'working', about: 'at work, 1 of 20 min', reason: '' }],
    },
  ],
  tools: [
    {
      ...{ id: 'claude', name: 'Claude Code', version: '1.0.0', newest: '2.0.0', isSignedIn: true },
      ...{ next: { does: 'update', command: 'claude update' }, isBusy: false, said: null },
    },
    {
      ...{ id: 'grok', name: 'Grok', version: null, newest: '1.0.0', isSignedIn: null },
      ...{ next: { does: 'install', command: 'curl x | bash' }, isBusy: false, said: null },
    },
  ],
  usage: [
    {
      ...{ agent: 'Codex', limit: 'week', used: 50, resets: Date.now() / 1000 + 86400 },
      pace: { used: 60, per: 'day', atReset: 110 },
    },
  ],
  models: { codex: [{ value: 'astra', name: 'Astra', about: 'Large' }] },
}
const CHAT: ChatState = {
  ...{
    kind: 'chat',
    agent: 'claude',
    from: null,
    goesOn: null,
    isCopy: false,
    isUntouched: true,
    is: 'idle',
    name: 'Pot',
    folder: '/tea',
    mode: 'manual',
    model: null,
  },
  models: [
    { value: 'default', name: 'Default', about: '' },
    { value: 'small', name: 'Small', about: 'Fast' },
  ],
}
const FILES: Files = { folder: '/home/files', notes: '', files: [] }

beforeEach(() => {
  ;[calls, streams, answers] = [[], [], {}]
  sessionStorage.clear()
  sessionStorage.setItem(KEY, 'the key')
  history.replaceState(null, '', '/')
  const serve = async (url: string, options: RequestInit = {}) => {
    const action = new URL(url, 'http://x').pathname.replace('/api/', '')
    if (action === 'events') {
      const headers = options.headers as Record<string, string>
      if (headers.Authorization !== 'Bearer the key') {
        return new Response('{}', { status: 401 })
      }
      streams.push(url)
      const body = new ReadableStream({
        start: one => {
          say = async (...events) => {
            await act(async () => {
              const text = events.map(event => `${JSON.stringify(event)}\n`).join('')
              const middle = Math.floor(text.length / 2) // it can come in any pieces
              one.enqueue(new TextEncoder().encode(text.slice(0, middle)))
              one.enqueue(new TextEncoder().encode(text.slice(middle)))
              await new Promise(resolve => setTimeout(resolve, 5))
            })
          }
          breakOff = () => one.close()
        },
      })
      return new Response(body)
    }
    calls.push({ action, body: JSON.parse(String(options.body)) })
    const { status = 200, body } = answers[action]?.() ?? { body: {} }
    return new Response(JSON.stringify(body), { status })
  }
  vi.stubGlobal('fetch', vi.fn(serve))
  Element.prototype.scrollTo = vi.fn() as never
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
    this.dispatchEvent(new window.Event('close'))
  }
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The list on the left. What is at work is in the trees as well. */
const list = () => within(screen.getByRole('navigation', { name: 'Projects and sessions' }))
const start = async () => {
  const user = userEvent.setup()
  streams = []
  render(<App />)
  await waitFor(() => expect(streams).toHaveLength(1))
  await say({ type: 'hub', hub: HUB })
  return user
}
/** Show the sessions of a project, without opening it. */
const unfold = (name: string) => {
  const summary = list().getByRole('button', { name }).closest('summary')!
  summary.parentElement!.setAttribute('open', '') // a click does this in a browser
}
/** Open the first session, with these items in it. */
const openChat = async (items: Item[] = [], state: Partial<ChatState> = {}) => {
  const user = await start()
  unfold('tea')
  await user.click(list().getByRole('button', { name: /Pot/ }))
  await waitFor(() => expect(streams).toHaveLength(2))
  await say({ type: 'hub', hub: HUB }, { type: 'all', items, state: { ...CHAT, ...state }, files: FILES })
  return user
}
const last = () => calls.at(-1)
const asked = (more: object): Item =>
  ({
    id: 'a1',
    request: 'r',
    tool: 'Write',
    about: 'a.txt',
    input: {},
    always: [],
    isOpen: true,
    kind: 'ask',
    ...more,
  }) as Item

test('the code in the address becomes the key, and leaves the address', async () => {
  sessionStorage.clear()
  location.hash = '#once'
  answers.enter = () => ({ body: { key: 'the key' } })
  // The page exchanges the code once, when it is loaded.
  vi.resetModules()
  const { App: Fresh } = await import('./App.tsx')
  render(<Fresh />)
  await waitFor(() => expect(streams).toHaveLength(1))
  expect(calls).toEqual([{ action: 'enter', body: { code: 'once' } }])
  expect(location.hash).toBe('')
})

test('a window without a key says how to open one', async () => {
  sessionStorage.setItem(KEY, 'an old key')
  render(<App />)
  expect(await screen.findByText(/cannot talk to Agent Hub/)).toBeTruthy()
  expect(screen.getByText('agent-hub')).toBeTruthy()
})

test('a lost connection is found again, and the window shows the same session', async () => {
  await openChat()
  breakOff()
  expect(await screen.findByText(/does not answer/)).toBeTruthy()
  await waitFor(() => expect(streams).toHaveLength(3), { timeout: 3000 })
  expect(streams[2]).toBe(streams[1])
  await say({ type: 'hub', hub: HUB })
  expect(screen.queryByText(/does not answer/)).toBeNull()
})

test('sessions open from the list: known ones at once, others through Agent Hub', async () => {
  const user = await start()
  answers.open = () => ({ body: { session: 's2' } })
  unfold('tea')
  await user.click(list().getByRole('button', { name: /Cup/ }))
  expect(last()).toEqual({ action: 'open', body: { log: 'c1' } })
  await waitFor(() => expect(streams.at(-1)).toContain('session=s2'))
})

test('a new session starts in a project', async () => {
  const user = await start()
  answers.new = () => ({ body: { session: 's3' } })
  await user.click(screen.getByRole('button', { name: 'New session in tea' }))
  expect(last()).toEqual({ action: 'new', body: { project: '/tea' } })
  await waitFor(() => expect(streams).toHaveLength(2))
})

test('a message goes out with Enter, and a new line with Shift', async () => {
  const user = await openChat()
  const box = screen.getByLabelText('Message') as HTMLTextAreaElement
  await user.type(box, 'one{Shift>}{Enter}{/Shift}two{Enter}')
  expect(last()).toEqual({ action: 'send', body: { session: 's1', text: 'one\ntwo' } })
  expect(box.value).toBe('')
  await user.type(box, '  {Enter}')
  expect(calls).toHaveLength(1) // nothing to send
})

test('trust is asked first: a yes sends the message, a no gives it back', async () => {
  const user = await openChat()
  const box = screen.getByLabelText('Message') as HTMLTextAreaElement
  answers.send = () => ({ body: { ask: 'trust', folder: '/tea' } })
  await user.type(box, 'hello{Enter}')
  await user.click(await screen.findByRole('button', { name: 'Do not send' }))
  expect(box.value).toBe('hello')
  await user.type(box, '{Enter}')
  answers.send = () => ({ body: { ask: 'elsewhere' } })
  await user.click(await screen.findByRole('button', { name: 'Trust this folder' }))
  expect(last()?.body).toEqual({ session: 's1', text: 'hello', trusts: '/tea' })
  answers.send = () => ({ body: {} })
  await user.click(await screen.findByRole('button', { name: 'Go on anyway' }))
  expect(last()?.body).toEqual({ session: 's1', text: 'hello', trusts: '/tea', goesOn: true })
  expect(box.value).toBe('')
})

test('a message that waits for an answer about trust is not lost when another session is shown', async () => {
  const user = await openChat()
  answers.send = () => ({ body: { ask: 'trust', folder: '/tea' } })
  await user.type(screen.getByLabelText('Message'), 'hello{Enter}')
  await screen.findByRole('button', { name: 'Trust this folder' })
  answers.open = () => ({ body: { session: 's2' } })
  const all: Event = { type: 'all', items: [], state: CHAT, files: FILES }
  await user.click(list().getByRole('button', { name: /Cup/ }))
  await waitFor(() => expect(streams).toHaveLength(3))
  await say(all)
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('')
  await user.click(list().getByRole('button', { name: /Pot/ }))
  await waitFor(() => expect(streams).toHaveLength(4))
  await say(all)
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
})

test('a message that could not be sent comes back with the reason', async () => {
  const user = await openChat()
  answers.send = () => ({ status: 409, body: { error: 'There is no folder /tea.' } })
  await user.type(screen.getByLabelText('Message'), 'hello{Enter}')
  expect((await screen.findByRole('alert')).textContent).toContain('There is no folder /tea.')
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
})

/** The page draws pictures again that are too large. Nothing here can draw, so this only says what was asked for. */
const canDraw = (width: number, height: number) => {
  const drawn: number[][] = []
  vi.stubGlobal('createImageBitmap', async (file: File) => {
    if (!file.type.startsWith('image/')) {
      throw new Error('no picture')
    }
    return { width, height }
  })
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(...size: number[]) {
        drawn.push(size)
      }
      getContext = () => ({ drawImage: () => {} })
      convertToBlob = async ({ type }: { type: string }) => new Blob(['small'], { type })
    },
  )
  return drawn
}
const PNG = new File(['tea'], 'tea.png', { type: 'image/png' })
const ADDRESS = 'data:image/png;base64,dGVh'
const LIST = new File(['tea'], 'list.txt', { type: 'text/plain' })
/** What is attached and not sent yet: the address of a picture, or the name of another file. */
const added = () =>
  [...(screen.queryByRole('list', { name: 'Attached to this message' })?.children ?? [])].map(
    one => one.querySelector('img')?.getAttribute('src') ?? one.querySelector('.file')?.textContent,
  )

test('files of any kind are pasted, dropped or picked, can be removed, and go out with the message', async () => {
  const drawn = canDraw(800, 600)
  const user = await openChat()
  const field = screen.getByLabelText('Message')
  const paste = (files: File[], text = '') => fireEvent.paste(field, { clipboardData: { files, getData: () => text } })
  paste([PNG])
  await waitFor(() => expect(added()).toEqual([ADDRESS]))
  paste([PNG], 'a table from an office program')
  const drop = createEvent.drop(window, {
    dataTransfer: { files: [new File(['pot'], 'p.webp', { type: 'image/webp' })] },
  })
  fireEvent(window, drop)
  expect(drop.defaultPrevented).toBe(true) // or the browser would show the picture instead of this page
  await waitFor(() => expect(added()).toHaveLength(2))
  await user.upload(screen.getByLabelText('Files'), [LIST])
  await waitFor(() => expect(added()).toHaveLength(3))
  await user.click(screen.getByRole('button', { name: 'Remove p.webp' }))
  expect(added()).toEqual([ADDRESS, 'list.txt'])
  await user.type(field, 'look{Enter}')
  const files = [{ name: 'list.txt', data: 'dGVh' }]
  expect(last()).toEqual({ action: 'send', body: { session: 's1', text: 'look', pictures: [ADDRESS], files } })
  expect(added()).toEqual([])
  expect(drawn).toEqual([])
  const text = withFiles('look', ['/home/files/attached/my list.txt'])
  await say({ type: 'items', items: [{ id: 'y', kind: 'you', text, pictures: [ADDRESS] }] })
  expect(screen.getByRole('log').textContent).toBe('lookmy list.txt')
  await user.click(screen.getByRole('button', { name: 'my list.txt' }))
  expect(last()?.body).toEqual({ session: 's1', href: '/home/files/attached/my%20list.txt' })
  const shown = screen.getByRole('img', { name: 'From you' })
  expect(shown.getAttribute('src')).toBe(ADDRESS)
  await user.click(shown)
  expect(shown.className).toBe('large')
})

/** Reading a picture takes until the returned function is called. */
const readSlowly = () => {
  canDraw(800, 600)
  let goOn = () => {}
  const picture = new Promise(resolve => {
    goOn = () => resolve({ width: 800, height: 600 })
  })
  vi.stubGlobal('createImageBitmap', () => picture)
  return () => goOn()
}

test('a picture that is still being read goes along to another agent', async () => {
  const goOn = readSlowly()
  const user = await openChat()
  const field = screen.getByLabelText('Message') as HTMLTextAreaElement
  await user.type(field, 'look')
  fireEvent.paste(field, { clipboardData: { files: [PNG], getData: () => '' } })
  answers.model = () => ({ body: { session: 's2' } })
  const inside = await menu(user, 'Model')
  await user.click(inside.getByRole('tab', { name: /Codex/ }))
  await user.click(inside.getByRole('button', { name: 'Default model' }))
  expect(last()?.action).not.toBe('model')
  goOn()
  await waitFor(() => expect(streams.at(-1)).toContain('session=s2'))
  await say({ type: 'hub', hub: HUB }, { type: 'all', items: [], state: CHAT, files: FILES })
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('look')
  expect(added()).toEqual([ADDRESS])
  await user.click(screen.getByRole('button', { name: 'Remove tea.png' }))
})

test('a picture that is still being read is there when the session is opened again', async () => {
  const goOn = readSlowly()
  const user = await openChat()
  fireEvent.paste(screen.getByLabelText('Message'), { clipboardData: { files: [PNG], getData: () => '' } })
  answers.open = () => ({ body: { session: 's2' } })
  const all: Event = { type: 'all', items: [], state: CHAT, files: FILES }
  await user.click(list().getByRole('button', { name: /Cup/ }))
  await waitFor(() => expect(streams).toHaveLength(3))
  await say(all)
  await user.click(list().getByRole('button', { name: /Pot/ }))
  await waitFor(() => expect(streams).toHaveLength(4))
  await say(all)
  expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)
  goOn()
  await waitFor(() => expect(added()).toEqual([ADDRESS]))
  await user.click(screen.getByRole('button', { name: 'Remove tea.png' }))
})

test('a picture that is still being read reaches the session that another window put in place of this one', async () => {
  const goOn = readSlowly()
  const user = await openChat()
  const field = screen.getByLabelText('Message')
  await user.type(field, 'look')
  fireEvent.paste(field, { clipboardData: { files: [PNG], getData: () => '' } })
  const sessions = [row({ id: 's2', name: 'Lid' })]
  const all: Event = { type: 'all', items: [], state: CHAT, files: FILES }
  await say(
    { type: 'gone', instead: 's2' },
    { type: 'hub', hub: { ...HUB, projects: [{ ...HUB.projects![0], sessions }] } },
  )
  await user.click(list().getByRole('button', { name: /Lid/ }))
  await waitFor(() => expect(streams.at(-1)).toContain('session=s2'))
  await say(all)
  expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)
  goOn()
  await waitFor(() => expect(added()).toEqual([ADDRESS]))
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('look')
  await user.click(screen.getByRole('button', { name: 'Remove tea.png' }))
})

test('a message waits until the files that belong to it are read', async () => {
  const goOn = readSlowly()
  const user = await openChat()
  const field = screen.getByLabelText('Message') as HTMLTextAreaElement
  fireEvent.paste(field, { clipboardData: { files: [PNG], getData: () => '' } })
  const sent = calls.length
  await user.type(field, 'look{Enter}')
  expect([calls.length, field.value]).toEqual([sent, 'look'])
  expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText('Reading the files…')).toBeTruthy()
  goOn()
  await waitFor(() => expect(added()).toEqual([ADDRESS]))
  await user.type(field, '{Enter}')
  expect(last()?.body).toEqual({ session: 's1', text: 'look', pictures: [ADDRESS] })
})

test('files can go out alone, and come back when they were not sent', async () => {
  canDraw(800, 600)
  const user = await openChat()
  answers.send = () => ({ body: { ask: 'trust', folder: '/tea' } })
  await user.upload(screen.getByLabelText('Files'), [PNG, LIST])
  await waitFor(() => expect(added()).toEqual([ADDRESS, 'list.txt']))
  await user.click(screen.getByRole('button', { name: 'Send' }))
  await user.click(await screen.findByRole('button', { name: 'Do not send' }))
  expect(added()).toEqual([ADDRESS, 'list.txt'])
  answers.send = () => ({ status: 413, body: { error: 'This is too long.' } })
  await user.click(screen.getByRole('button', { name: 'Send' }))
  expect((await screen.findByRole('alert')).textContent).toContain('This is too long.')
  expect(added()).toEqual([ADDRESS, 'list.txt'])
  await user.click(screen.getByRole('button', { name: 'Remove tea.png' }))
  await user.click(screen.getByRole('button', { name: 'Remove list.txt' }))
  const sent = calls.length
  await user.click(screen.getByRole('button', { name: 'Send' }))
  expect(calls).toHaveLength(sent) // there is nothing to send
})

test('a picture that the agents could not read is made into one that they can, and a file can be too large', async () => {
  const drawn = canDraw(4000, 1000)
  const user = await openChat()
  const film = new File(['x'], 'film.mp4', { type: 'video/mp4' })
  Object.defineProperty(film, 'size', { value: 21 * 1024 * 1024 })
  await user.upload(screen.getByLabelText('Files'), [PNG, film])
  await waitFor(() => expect(added()).toEqual(['data:image/webp;base64,c21hbGw=']))
  expect(drawn).toEqual([[2000, 500]])
  expect((await screen.findByRole('alert')).textContent).toContain('film.mp4 is too large to attach')
  const again = canDraw(800, 600)
  await user.upload(screen.getByLabelText('Files'), [new File(['x'], 'old.bmp', { type: 'image/bmp' })])
  await waitFor(() => expect(added()).toHaveLength(2))
  expect(again).toEqual([[800, 600]])
})

test('an answer grows in its place, and its text never becomes part of the page', async () => {
  await openChat([
    { id: 'y', kind: 'you', text: 'hi' },
    { id: 't', kind: 'text', text: 'Hel' },
  ])
  await say({
    type: 'items',
    items: [
      { id: 't', kind: 'text', text: '**Hello** <img src=x onerror=alert(1)>' },
      { id: 'n', kind: 'note', text: 'Stopped.' },
    ],
  })
  const log = screen.getByRole('log')
  expect(log.querySelector('strong')?.textContent).toBe('Hello')
  expect(log.querySelector('img')).toBeNull()
  expect([...log.children].map(one => one.textContent)).toEqual([
    'hi',
    'Hello <img src=x onerror=alert(1)>',
    'Stopped.',
  ])
})

test('a link opens a web page in the browser and a file in VS Code, and runs nothing', async () => {
  const text = '[web](https://example.com) [file](a.md:3) [bad](javascript:alert(1))'
  const user = await openChat([{ id: 't', kind: 'text', text }])
  const web = screen.getByRole('link', { name: 'web' })
  expect([web.getAttribute('href'), web.getAttribute('rel')]).toEqual(['https://example.com', 'noopener noreferrer'])
  await user.click(screen.getByRole('button', { name: 'file' }))
  expect(last()).toEqual({ action: 'file', body: { session: 's1', href: 'a.md:3' } })
  expect(screen.queryByRole('link', { name: 'bad' })).toBeNull()
})

test('the page asks for a picture when it is in sight, and says what is wrong with one', async () => {
  const seen: (() => Promise<void>)[] = []
  class Observer {
    constructor(tell: (all: { isIntersecting: boolean }[]) => void) {
      tell([{ isIntersecting: false }])
      seen.push(() => act(async () => tell([{ isIntersecting: true }])))
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('IntersectionObserver', Observer)
  const address = 'data:image/png;base64,AAAA'
  const step = { kind: 'tool' as const, tool: 'Read', about: 'a.png', input: {}, state: 'done' as const }
  const text = 'So: ![the pot](out/b.png) ![far](https://example.com/c.png)'
  answers.picture = () => ({ body: { address } })
  const user = await openChat([
    { id: 'a', ...step, pictures: ['/home/my pot/1'] },
    { id: 't', kind: 'text', text },
  ])
  const asked = () => calls.filter(({ action }) => action === 'picture').map(({ body }) => body)
  const log = within(screen.getByRole('log'))
  expect([seen.length, asked(), log.queryAllByRole('img')]).toEqual([2, [], []])
  await seen[0]()
  expect(asked()).toEqual([{ session: 's1', href: '/home/my%20pot/1' }])
  const first = await log.findByRole('img', { name: 'Read a.png' })
  expect(first.getAttribute('src')).toBe(address)
  await user.click(first)
  expect(first.className).toBe('large')
  answers.picture = () => ({ status: 409, body: { error: 'There is no file /tea/out/b.png.' } })
  await seen[1]()
  await screen.findByText('the pot: There is no file /tea/out/b.png.')
  expect(screen.getByRole('link', { name: 'far' }).getAttribute('href')).toBe('https://example.com/c.png')
  expect(log.getAllByRole('img')).toHaveLength(1)
  answers.picture = () => ({ body: { address } })
  await say({ type: 'files', files: { ...FILES, notes: '![my note](note.png)' } })
  await seen.at(-1)!()
  expect(asked().at(-1)).toEqual({ session: 's1', href: 'note.png' })
  await within(screen.getByRole('complementary')).findByRole('img', { name: 'my note' })
})

test('an approval shows everything that will happen', async () => {
  const always = [{ type: 'addRules', rules: [{ toolName: 'Write', ruleContent: 'a.txt' }] }]
  const user = await openChat([asked({ input: { file_path: 'a.txt', content: 'one\ntwo' }, always })])
  const card = screen.getByText('May I use Write?').closest('section')!
  expect(card.textContent).toContain('a.txt+ one+ two')
  await user.click(screen.getByRole('button', { name: 'Allow for this chat: Write(a.txt)' }))
  expect(last()?.body).toEqual({ session: 's1', item: 'a1', answer: { allow: true, always: true } })
  await user.click(screen.getByRole('button', { name: 'Allow' }))
  expect(last()?.body.answer).toEqual({ allow: true })
  await user.type(screen.getByLabelText('Reason'), 'Use b.txt{Enter}')
  expect(last()?.body.answer).toEqual({ allow: false, message: 'Use b.txt' })
  await say({ type: 'items', items: [asked({ isOpen: false, answer: { allow: false, message: 'Use b.txt' } })] })
  expect(screen.getByText('Not allowed: Write a.txt (Use b.txt)')).toBeTruthy()
})

test('a changed file shows what goes and what comes, and a command is shown whole', async () => {
  const edit = { file_path: 'a.txt', old_string: 'tea', new_string: 'pot', replace_all: true }
  await openChat([asked({ input: edit }), asked({ id: 'a2', input: { command: 'rm x\nrm y', timeout: 5 } })])
  const [first, second] = [...screen.getByRole('log').querySelectorAll('section')]
  expect(first.textContent).toContain('Everywhere in the file:- tea+ pot')
  expect(second.textContent).toContain('rm x\nrm y\n{\n  "timeout": 5\n}')
})

test('questions need an answer each: a choice, several, or own words', async () => {
  const questions = [
    { question: 'Tea?', options: [{ label: 'Green' }, { label: 'Black' }] },
    { question: 'With?', multiSelect: true, options: [{ label: 'Milk' }, { label: 'Sugar' }] },
  ]
  const user = await openChat([asked({ kind: 'question', input: { questions } })])
  await user.click(screen.getByLabelText('Green'))
  await user.click(screen.getByRole('button', { name: 'Send answer' }))
  expect(screen.getByText('Please answer every question.')).toBeTruthy()
  expect(calls).toHaveLength(0)
  const [own, more] = screen.getAllByLabelText('Something else')
  await user.type(own, 'Mint') // instead of Green
  await user.click(screen.getByLabelText('Milk'))
  await user.click(screen.getByLabelText('Sugar'))
  await user.type(more, 'Honey')
  await user.click(screen.getByRole('button', { name: 'Send answer' }))
  expect(last()?.body.answer).toEqual({ allow: true, answers: { 'Tea?': 'Mint', 'With?': 'Milk, Sugar, Honey' } })
})

test('a plan is started or changed', async () => {
  const user = await openChat([asked({ kind: 'plan', input: { plan: '# Buy tea' } })])
  expect(screen.getByRole('heading', { name: 'Buy tea' })).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Start' }))
  expect(last()?.body.answer).toEqual({ allow: true })
})

/** Open a menu, and return what is in it. */
const menu = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole('button', { name }))
  return within(screen.getByRole('dialog', { name }))
}
const names = (inside: ReturnType<typeof within>) =>
  [...inside.queryAllByRole('button', { pressed: true }), ...inside.queryAllByRole('button', { pressed: false })].map(
    one => `${one.getAttribute('aria-pressed') === 'true' ? '✓ ' : ''}${one.querySelector('strong')?.textContent}`,
  )

test('mode, model and stop', async () => {
  const user = await openChat([], { is: 'working' })
  answers.model = () => ({ body: { session: 's1' } })
  const model = await menu(user, 'Model')
  expect(names(model)).toEqual(['✓ Default', 'Small'])
  await user.click(model.getByRole('button', { name: /^Small.*Fast/ }))
  expect(last()).toEqual({ action: 'model', body: { session: 's1', agent: 'claude', model: 'small' } })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('button', { name: 'Model' }).textContent).toBe('Default') // until Agent Hub says so
  const mode = await menu(user, 'Mode')
  expect(names(mode)).toEqual(['✓ Manual', 'Accept edits', 'Plan', 'Auto'])
  await user.click(mode.getByRole('button', { name: /^Plan.*presents a plan before editing/ }))
  expect(last()).toEqual({ action: 'mode', body: { session: 's1', mode: 'plan' } })
  await user.click(screen.getByRole('button', { name: 'Stop' }))
  expect(last()).toEqual({ action: 'stop', body: { session: 's1' } })
  await say({ type: 'state', state: { ...CHAT, mode: 'auto', model: 'small' } })
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Mode' }).textContent).toBe('Auto')
  expect(screen.getByRole('button', { name: 'Model' }).textContent).toBe('Small')
})

test('a menu closes with Escape and with a click beside it', async () => {
  const user = await openChat()
  await menu(user, 'Mode')
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Mode' }))
  await menu(user, 'Mode')
  await user.click(screen.getByRole('log'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(calls).toEqual([])
})

test('each agent has a tab with its models and how much of its limits is used', async () => {
  const user = await openChat([], { isUntouched: false })
  const codex = { ...HUB.tools[0], id: 'codex', name: 'Codex', next: null } as const
  await say({ type: 'hub', hub: { ...HUB, tools: [...HUB.tools, codex] } })
  const inside = await menu(user, 'Model')
  const tabs = inside.getAllByRole('tab')
  expect(tabs.map(one => one.textContent)).toEqual(['Claude', 'Codex50% used', 'Antigravity', 'Grok'])
  expect(tabs[0].getAttribute('aria-selected')).toBe('true')
  await user.click(tabs[3])
  expect(inside.getByText(/Grok is not installed/)).toBeTruthy()
  await user.click(tabs[1])
  expect(names(inside)).toEqual(['Default model', 'Astra'])
  expect(inside.getByText(/Codex goes on in a new session/)).toBeTruthy()
  // The message that was written for this session goes along.
  await user.type(screen.getByLabelText('Message'), 'hello')
  const again = await menu(user, 'Model')
  await user.click(again.getByRole('tab', { name: /Codex/ }))
  answers.model = () => ({ body: { session: 's2' } })
  await user.click(again.getByRole('button', { name: /Astra/ }))
  expect(last()).toEqual({ action: 'model', body: { session: 's1', agent: 'codex', model: 'astra' } })
  await waitFor(() => expect(streams.at(-1)).toContain('session=s2'))
  const state: ChatState = { ...CHAT, agent: 'codex', goesOn: 'claude', models: [] }
  await say({ type: 'hub', hub: HUB }, { type: 'all', items: [], state, files: FILES })
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
  const header = screen.getByRole('main').querySelector('h1')!.parentElement
  expect(header?.textContent).toContain('Agent Hub sessionCodex')
})

test('from the menu the owner gets to where an agent is installed', async () => {
  const user = await openChat()
  const inside = await menu(user, 'Model')
  await user.click(inside.getByRole('tab', { name: /Grok/ }))
  await user.click(inside.getByRole('button', { name: 'Agents and limits' }))
  expect(within(screen.getByRole('dialog')).getByText('curl x | bash')).toBeTruthy()
})

test('another agent before the first message takes the place of the session', async () => {
  const user = await openChat()
  const inside = await menu(user, 'Model')
  await user.click(inside.getByRole('tab', { name: /Codex/ }))
  expect(inside.queryByText(/goes on in a new session/)).toBeNull()
  answers.model = () => ({ body: { session: 's2' } })
  await user.click(inside.getByRole('button', { name: 'Default model' }))
  expect(last()?.body).toEqual({ session: 's1', agent: 'codex', model: null })
  await waitFor(() => expect(streams.at(-1)).toContain('session=s2'))
  await say({ type: 'hub', hub: HUB }, { type: 'all', items: [], state: CHAT, files: FILES })
  await moved(() => user.click(screen.getByRole('button', { name: 'Back' })))
  expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy() // the first session is gone
})

test('a worker can be watched and stopped, but takes no messages', async () => {
  const user = await start()
  await user.click(screen.getByRole('button', { name: /pot.*at work/ }))
  await waitFor(() => expect(streams.at(-1)).toContain('run=run-1&part=pot'))
  const state = { kind: 'worker', is: 'working', name: 'pot', agent: 'claude', about: 'at work' } as const
  await say({ type: 'hub', hub: HUB }, { type: 'all', items: [], state, files: null })
  expect(screen.queryByLabelText('Message')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Stop' }))
  expect(last()).toEqual({ action: 'stop', body: { run: 'run-1', part: 'pot' } })
})

test('the notes and files of the session are beside the chat', async () => {
  const user = await openChat()
  await say({ type: 'files', files: { ...FILES, notes: '# Next', files: [{ name: 'list.txt', size: 2048 }] } })
  const side = within(screen.getByRole('complementary'))
  expect(side.getByRole('heading', { name: 'Next' })).toBeTruthy()
  await user.click(side.getByRole('button', { name: /list\.txt.*2 KB/ }))
  expect(last()).toEqual({ action: 'file', body: { session: 's1', href: '/home/files/list.txt' } })
})

test('the agents show their version, their button and the command behind it', async () => {
  const user = await start()
  await user.click(screen.getByRole('button', { name: 'Agents and limits (2 to do)' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('version 1.0.0, newest 2.0.0, signed in')).toBeTruthy()
  expect(dialog.getByText('curl x | bash')).toBeTruthy()
  await user.click(dialog.getByRole('button', { name: 'Update' }))
  expect(last()).toEqual({ action: 'tool', body: { tool: 'claude' } })
  await user.click(dialog.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('the sessions of Agent Hub, Claude Code and Codex are apart, and the open one says what it is', async () => {
  await openChat()
  const sessions = [
    ...[row({ log: 'c2', from: 'claude', name: 'Bag' }), row({ log: 'c1', from: 'codex', name: 'Cup' })],
    ...[row({ id: 's2', from: 'claude', name: 'Lid' }), row({ id: 's1', name: 'Pot' })],
  ]
  await say({ type: 'hub', hub: { ...HUB, projects: [{ ...HUB.projects![0], sessions }] } })
  const names = (kind: string) =>
    within(screen.getByRole('region', { name: `${kind} sessions in tea` }))
      .getAllByRole('button')
      .map(one => one.querySelector('.name')?.textContent)
  expect([names('Agent Hub'), names('Claude Code'), names('Codex')]).toEqual([['Pot'], ['Bag', 'Lid'], ['Cup']])
  const header = within(screen.getByRole('main')).getByRole('heading', { level: 1 }).parentElement
  expect(header?.textContent).toContain('Agent Hub session')
  await say({ type: 'state', state: { ...CHAT, from: 'claude' } })
  expect(header?.textContent).toContain('Claude Code session')
})

test('before the first message, the page says what it goes on with', async () => {
  await openChat()
  const box = () => screen.getByLabelText('Message').closest('footer')!.textContent
  expect(box()).not.toMatch(/goes on|starts with|reads/)
  await say({ type: 'state', state: { ...CHAT, from: 'claude' } })
  expect(box()).toContain('Your message goes on in this same Claude Code session')
  await say({ type: 'state', state: { ...CHAT, agent: 'codex', from: 'codex' } })
  expect(box()).toContain('Your message goes on in this same Codex session')
  await say({ type: 'state', state: { ...CHAT, goesOn: 'claude', isCopy: true } })
  expect(box()).toContain('starts with all of what was said in the earlier session with Claude. That session stays')
  await say({ type: 'state', state: { ...CHAT, goesOn: 'codex' } })
  expect(box()).toContain('Claude first reads what was said in the earlier session with Codex')
  await say({ type: 'state', state: { ...CHAT, goesOn: 'codex', isUntouched: false } })
  expect(box()).not.toContain('first reads')
})

test('a session of another program can be continued as one of Agent Hub', async () => {
  const user = await openChat()
  const name = 'Continue as Agent Hub session'
  expect(screen.queryByRole('button', { name })).toBeNull() // it is one already
  await say({ type: 'state', state: { ...CHAT, agent: 'codex', from: 'codex' } })
  answers.continue = () => ({ body: { session: 's2' } })
  await user.click(screen.getByRole('button', { name }))
  expect(last()).toEqual({ action: 'continue', body: { session: 's1' } })
  await waitFor(() => expect(streams.at(-1)).toContain('session=s2'))
})

test('a Codex session has the modes and models of Codex, and no notes', async () => {
  const user = await openChat()
  const models = [{ value: 'astra', name: 'Astra', about: 'Large' }]
  const state: ChatState = { ...CHAT, agent: 'codex', from: 'codex', model: 'old', models }
  await say({ type: 'all', items: [], state, files: null })
  answers.model = () => ({ body: { session: 's1' } })
  const mode = await menu(user, 'Mode')
  expect(names(mode)).toEqual(['✓ Manual', 'Auto'])
  const inside = await menu(user, 'Model')
  expect(inside.queryByRole('tab')).toBeNull() // it stays one of Codex
  expect(names(inside)).toEqual(['✓ old', 'Astra']) // it goes on with the one that it had
  await user.click(inside.getByRole('button', { name: /Astra/ }))
  expect(last()).toEqual({ action: 'model', body: { session: 's1', agent: 'codex', model: 'astra' } })
  await say({ type: 'state', state: { ...state, model: 'astra' } })
  expect(names(await menu(user, 'Model'))).toEqual(['✓ Astra'])
  expect(screen.queryByRole('heading', { name: 'Notes' })).toBeNull()
})

test('the changes of Codex are shown whole: new, deleted, moved and in part', async () => {
  const changes = [
    { path: 'new.txt', kind: { type: 'add' }, diff: 'tea\npot\n' },
    { path: 'old.txt', kind: { type: 'delete' }, diff: 'cup\n' },
    { path: 'a.txt', kind: { type: 'update', move_path: 'b.txt' }, diff: '@@ -1 +1 @@\n-one\n+two\n same\n' },
  ]
  const always = [{ type: 'these files' }]
  await openChat([
    asked({ tool: 'Edit', about: '', input: { changes, 'May then change everything in': '/tea' }, always }),
  ])
  const card = screen.getByText('May I use Edit?').closest('section')!
  expect(card.textContent).toContain('new.txt+ tea+ potold.txt (deleted)- cupa.txt → b.txt@@ -1 +1 @@-one+two same')
  expect(card.textContent).toContain('"May then change everything in": "/tea"')
  expect([...card.querySelectorAll('.added, .removed')].map(one => one.textContent)).toEqual([
    ...['+ tea', '+ pot', '- cup', '-one', '+two'],
  ])
  expect(screen.getByRole('button', { name: 'Allow for this chat: these files' })).toBeTruthy()
})

const project = (folder: string, root: string | null, last = 0, name: string | null = null) => ({
  ...{ name: folder.split('/').at(-1)!, folder, root, last: last && Date.now() / 1000 - last, problem: null },
  sessions: name ? [row({ log: name, from: 'claude', name, folder })] : [],
})
/** The line of a project in the list, with all that it holds. */
const group = (name: string) => list().getByText(name).closest('details')!

test('a repository is shown inside its project, and the latest comes first', async () => {
  await start()
  const projects = [
    ...[project('/src/tea/far/pot', '/src/tea', 3600, 'Lid'), project('/src/milk', null, 7200, 'Cow')],
    ...[project('/src/tea', null, 10_800, 'Leaves'), project('/src/tea/cup', '/src/tea')],
  ]
  await say({ type: 'hub', hub: { ...HUB, projects } })
  expect([...document.querySelectorAll('.projects > details')]).toEqual([group('tea'), group('milk')])
  expect([group('pot'), group('cup')].map(one => one.parentElement)).toEqual([group('tea'), group('tea')])
  expect(group('tea').querySelector('summary')!.textContent).toContain('1 h') // the repository in it was used last
  expect(group('cup').querySelector('summary')!.textContent).toBe('cup+') // never used
  projects[0].sessions = [row({ id: 's2', name: 'Lid', is: 'working' })]
  await say({ type: 'hub', hub: { ...HUB, projects: [...projects] } })
  expect([group('tea').open, group('pot').open, group('milk').open]).toEqual([true, true, false])
})

test('sessions outside the projects are folded, with their folders, and open like the others', async () => {
  const user = await start()
  const others = [row({ log: 'c7', from: 'claude', name: 'Loaf', folder: '/src/bread' })]
  await say({ type: 'hub', hub: { ...HUB, others } })
  const all = group('Other sessions')
  expect(all.open).toBe(false)
  all.open = true
  answers.open = () => ({ body: { session: 's7' } })
  await user.click(within(all).getByRole('button', { name: /Loaf.*2 h, bread/ }))
  expect(last()).toEqual({ action: 'open', body: { log: 'c7' } })
  await waitFor(() => expect(streams.at(-1)).toContain('session=s7'))
  await say({ type: 'hub', hub: { ...HUB, others: [{ ...others[0], id: 's7', log: null }] } })
  expect(group('Other sessions').open).toBe(true)
})

test('the main page starts with adding a project, and suggests folders with sessions', async () => {
  const user = await start()
  const main = within(screen.getByRole('main'))
  await say({ type: 'hub', hub: { ...HUB, projects: [], suggested: ['/src/tea', '/src/milk'] } })
  await user.click(main.getByRole('button', { name: 'Add /src/tea' }))
  expect(last()).toEqual({ action: 'add', body: { folder: '/src/tea' } })
  const field = main.getByLabelText(/Its folder/) as HTMLInputElement
  answers.add = () => ({ status: 500, body: { error: 'There is no folder /pot.' } })
  await user.type(field, '/pot{Enter}')
  expect(last()).toEqual({ action: 'add', body: { folder: '/pot' } })
  expect((await screen.findByRole('alert')).textContent).toContain('There is no folder /pot.')
  expect(field.value).toBe('/pot') // to correct it
  answers.add = () => ({ body: {} })
  await user.type(field, 's{Enter}')
  expect(last()).toEqual({ action: 'add', body: { folder: '/pots' } })
  await waitFor(() => expect(field.value).toBe(''))
  // The next folder can be there before the answer for the last one.
  let answer = () => {}
  const real = fetch
  vi.stubGlobal('fetch', async (...all: Parameters<typeof fetch>) => {
    await new Promise<void>(resolve => {
      answer = resolve
    })
    return real(...all)
  })
  await user.type(field, '/cup{Enter}')
  await user.clear(field)
  await user.type(field, '/lid')
  await act(async () => answer())
  await waitFor(() => expect(last()).toEqual({ action: 'add', body: { folder: '/cup' } }))
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)))
  expect(field.value).toBe('/lid')
  vi.stubGlobal('fetch', real)
  // The page stays ready for another one, and the list only offers it.
  await say({ type: 'hub', hub: HUB })
  expect(field.isConnected).toBe(true)
  expect(list().queryByLabelText(/Its folder/)).toBeNull()
  await user.click(list().getByRole('button', { name: 'Add a project…' }))
  expect(document.activeElement).toBe(list().getByLabelText(/Its folder/))
})

test('the main page shows each project with its repositories, and starts a session in any of them', async () => {
  const user = await start()
  const pots = Array.from({ length: 10 }, (_, place) =>
    project(`/src/tea/pot-${place}`, '/src/tea', 60 * (place + 1), 'Lid'),
  )
  const tea = { ...project('/src/tea', null), problem: 'It holds too many folders to look at all of them.' }
  await say({ type: 'hub', hub: { ...HUB, projects: [...pots, tea] } })
  const card = within(screen.getByRole('region', { name: 'tea' }))
  expect(card.getByText(/10 repositories · used 1 min ago/)).toBeTruthy()
  expect(card.getByText(/too many folders/)).toBeTruthy()
  expect(card.getByRole('button', { name: /pot-0 *nothing is at work, used 1 min ago/ })).toBeTruthy()
  expect(card.queryByRole('button', { name: /^pot-9/ })).toBeNull()
  await user.click(card.getByRole('button', { name: '2 more' }))
  answers.new = () => ({ body: { session: 's3' } })
  await user.click(card.getByRole('button', { name: 'New session in pot-9' }))
  expect(last()).toEqual({ action: 'new', body: { project: '/src/tea/pot-9' } })
  await waitFor(() => expect(streams.at(-1)).toContain('session=s3'))
  await user.click(list().getByRole('button', { name: /Overview/ }))
  await user.click(within(screen.getByRole('region', { name: 'tea' })).getByRole('button', { name: 'Remove' }))
  expect(last()).toEqual({ action: 'remove', body: { project: '/src/tea' } })
  await user.click(screen.getByRole('button', { name: /pot-1 *nothing/ }))
  expect(within(screen.getByRole('main')).getByRole('heading', { level: 1 }).textContent).toBe('pot-1')
})

test('a session is moved to another project from its chat, but the assistant has none', async () => {
  const user = await openChat()
  const sessions = [row({ id: 's1', name: 'Pot' })]
  const projects = [{ ...project('/tea/lid', '/tea'), sessions }, project('/tea', null), project('/milk', null)]
  await say({ type: 'hub', hub: { ...HUB, projects } })
  const button = () => screen.getByRole('button', { name: 'Project' })
  expect(button().textContent).toBe('lid')
  await user.click(button())
  const menu = within(screen.getByRole('dialog', { name: 'Project' }))
  const choices = menu.getAllByRole('button').map(one => [one.querySelector('strong')?.textContent, one.ariaPressed])
  expect(choices).toEqual([
    ['tea', 'false'],
    ['lid', 'true'],
    ['milk', 'false'],
  ])
  await user.click(menu.getByRole('button', { name: /milk/ }))
  expect(last()).toEqual({ action: 'move', body: { session: 's1', project: '/milk' } })
  expect(screen.queryByRole('dialog', { name: 'Project' })).toBeNull()
  await say({ type: 'hub', hub: { ...HUB, projects: [project('/milk', null)], others: sessions } })
  expect(button().textContent).toBe('No project')
  await say({ type: 'hub', hub: { ...HUB, assistant: sessions[0], projects: [project('/milk', null)] } })
  expect(screen.queryByRole('button', { name: 'Project' })).toBeNull()
  // An earlier assistant is in no list.
  await say({ type: 'hub', hub: { ...HUB, projects: [project('/milk', null)] } })
  expect(screen.queryByRole('button', { name: 'Project' })).toBeNull()
})

test('each agent is there once, with all its limits', async () => {
  const user = await start()
  const limit = (agent: string, limit: string, used: number) => ({ ...HUB.usage[0], agent, limit, used, pace: null })
  const usage = [limit('Claude Code', 'week', 66), limit('Claude Code', '5 hours', 0), limit('Claude Code', 'day', 9)]
  await say({ type: 'hub', hub: { ...HUB, usage } })
  expect(screen.getAllByText('Claude Code')).toHaveLength(1)
  expect(screen.getAllByRole('meter').map(one => one.getAttribute('aria-label'))).toEqual([
    'Claude Code, week',
    'Claude Code, day',
  ])
  await user.click(screen.getByRole('button', { name: 'Agents and limits (2 to do)' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getAllByText('Claude Code')).toHaveLength(1)
  expect(dialog.getByRole('meter', { name: 'Claude Code, 5 hours' })).toBeTruthy()
  expect(dialog.getAllByRole('meter')).toHaveLength(3)
})

test('a limit that will not last is marked with the time when it is used up', async () => {
  await start()
  expect(screen.getByText(/⚠ about 60% a day, used up .*, starts again/)).toBeTruthy()
  expect((screen.getByRole('meter') as HTMLMeterElement).value).toBe(50)
})

test('a limit that is used up says when it starts again', async () => {
  await start()
  const usage = [{ ...HUB.usage[0], used: 100, pace: { used: 0, per: 'day' as const, atReset: 100 } }]
  await say({ type: 'hub', hub: { ...HUB, usage } })
  expect(screen.getByText(/^⚠ used up, starts again \w/)).toBeTruthy()
})

test('the title counts the sessions that need the owner, and Windows tells once', async () => {
  const told: string[] = []
  class Note {
    static permission = 'granted'
    constructor(text: string) {
      told.push(text)
    }
  }
  vi.stubGlobal('Notification', Note)
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  await start()
  const [project] = HUB.projects!
  const waiting = { ...HUB, projects: [{ ...project, sessions: [row({ id: 's1', name: 'Pot', is: 'waiting' })] }] }
  await say({ type: 'hub', hub: waiting }, { type: 'hub', hub: { ...waiting } })
  expect(document.title).toBe('(1) Agent Hub')
  expect(told).toEqual(['Pot needs your answer.'])
  await say({ type: 'hub', hub: HUB })
  expect(document.title).toBe('Agent Hub')
})

test('a session that is gone leaves the window', async () => {
  history.replaceState({ shown: { session: 'old' }, steps: 0 }, '')
  await start()
  await say({ type: 'gone' })
  expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy()
  await waitFor(() => expect(streams).toHaveLength(2))
})

test('what is taken along to another session does not replace what was written there', async () => {
  const user = await openChat()
  sessionStorage.setItem('agent-hub-draft-s2', 'from before')
  await user.type(screen.getByLabelText('Message'), 'hello')
  await say({ type: 'gone', instead: 's2' })
  await waitFor(() => expect(streams.at(-1)).toContain('session=s2'))
  await say({ type: 'hub', hub: HUB }, { type: 'all', items: [], state: CHAT, files: FILES })
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('from before\nhello')
})

test('when another window chose another agent, this one shows the new session, with what was written here', async () => {
  const user = await openChat()
  await user.type(screen.getByLabelText('Message'), 'hello')
  await say({ type: 'gone', instead: 's2' })
  await waitFor(() => expect(streams.at(-1)).toContain('session=s2'))
  await say({ type: 'hub', hub: HUB }, { type: 'all', items: [], state: { ...CHAT, agent: 'codex' }, files: FILES })
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
})

/** The browser says a little later that it went back. */
const moved = (go: () => unknown) =>
  act(async () => {
    const done = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
    await go()
    await done
  })

test('the back button goes through what was open, also the one of the mouse', async () => {
  const user = await start()
  // Beside the title, because it leaves the page and not the list. It is there on every page.
  const back = () => within(screen.getByRole('main')).getByRole('button', { name: 'Back' }) as HTMLButtonElement
  const title = () => screen.getByRole('main').querySelector('h1')?.textContent
  expect(back().disabled).toBe(true)
  await user.click(list().getByRole('button', { name: 'tea' }))
  expect(streams).toHaveLength(1) // the list has all that the page of a project shows
  await user.click(list().getByRole('button', { name: /Pot/ }))
  await waitFor(() => expect(streams.at(-1)).toContain('session=s1'))
  expect(back().disabled).toBe(false) // also while the session is still read
  await say({ type: 'hub', hub: HUB }, { type: 'all', items: [], state: CHAT, files: FILES })
  await user.click(list().getByRole('button', { name: /Pot/ })) // it is open already, and is no step
  expect([title(), back().disabled]).toEqual(['Pot', false])
  await moved(() => user.click(back()))
  expect(title()).toBe('tea')
  await moved(() => history.back()) // what a browser does for the mouse
  expect([title(), back().disabled]).toEqual(['Overview', true])
  await moved(() => history.forward())
  expect(title()).toBe('tea')
  cleanup()
  await start() // the window is loaded again
  expect([title(), back().disabled]).toEqual(['tea', false])
})

const HELPER: Helper = {
  ...{ id: 'h1', call: 'c1', parent: null, name: 'Look for tea', state: 'working', about: 'at work, 2 min' },
}
const inside = { ...HELPER, id: 'h2', call: 'c2', parent: 'h1', name: 'Look in the kitchen' }
/** A session that split a task, and started a sub-agent that started another one. */
const busy = (helpers = [HELPER, inside]): HubState => ({
  ...HUB,
  projects: [{ ...HUB.projects![0], sessions: [row({ id: 's1', name: 'Pot', is: 'working', helpers })] }],
  runs: [{ ...HUB.runs[0], session: 's1' }],
})
/** The names in a tree, each with those below it. */
const treeIn = (list: Element): unknown[] =>
  [...list.children].map(item => {
    const below = item.querySelector(':scope > .tree')
    const name = item.querySelector('.name')?.lastChild?.textContent
    return below ? [name, treeIn(below)] : name
  })

test('the overview shows who started whom, and opens each of them', async () => {
  const user = await start()
  await say({ type: 'hub', hub: busy() })
  const main = screen.getByRole('main')
  expect(treeIn(main.querySelector('.tree')!)).toEqual([
    [
      'Agent Hub',
      [
        [
          'Pot',
          [
            ['AH-5: tea', ['pot']],
            ['Look for tea', ['Look in the kitchen']],
          ],
        ],
      ],
    ],
  ])
  expect(main.textContent).toContain('1 session at work')
  expect(main.textContent).not.toContain('Split tasks from outside') // it belongs to the session
  expect(list().getByRole('button', { name: /Pot.*at work \+3/ })).toBeTruthy()
  await user.click(within(main).getByRole('button', { name: /Look in the kitchen/ }))
  await waitFor(() => expect(streams.at(-1)).toContain('session=s1&helper=h2'))
})

test('a project shows its tree, with the sessions of other programs and the projects in it', async () => {
  const user = await start()
  const [tea] = busy().projects!
  const sessions = [
    row({ log: 'c1', from: 'codex', name: 'Cup' }),
    row({ log: 'c2', from: 'claude', name: null, elsewhere: 'waiting' }),
    ...tea.sessions,
  ]
  const pot = {
    ...tea,
    name: 'lid',
    folder: '/tea/lid',
    root: '/tea',
    sessions: [row({ id: 's9', name: 'Knob', folder: '/tea/lid' })],
  }
  const hub = { ...busy(), projects: [{ ...tea, sessions }, pot, { ...tea, name: 'milk', folder: '/milk' }] }
  await user.click(list().getByRole('button', { name: 'tea' }))
  await say({ type: 'hub', hub })
  const main = within(screen.getByRole('main'))
  expect(treeIn(screen.getByRole('main').querySelector('.tree')!)).toEqual([
    [
      'tea',
      [
        'Without a name', // it needs the owner
        [
          'Pot',
          [
            ['AH-5: tea', ['pot']],
            ['Look for tea', ['Look in the kitchen']],
          ],
        ],
        'Cup',
        ['lid', [undefined]], // only how many are in it, because none of them is at work
      ],
    ],
  ])
  expect(main.getByRole('button', { name: /Cup.*Codex.*not at work, 2 h ago/ }).className).toBe('agent codex')
  expect(main.getByRole('button', { name: /^Pot.*Claude/ }).className).toBe('agent hub') // whoever answers in it
  expect(main.getByRole('button', { name: /Without a name.*needs your answer in Claude Code/ })).toBeTruthy()
  answers.open = () => ({ body: { session: 's2' } })
  await user.click(main.getByRole('button', { name: /Cup/ }))
  expect(last()).toEqual({ action: 'open', body: { log: 'c1' } })
  await waitFor(() => expect(streams.at(-1)).toContain('session=s2'))
})

test('a new session starts from the page of a project', async () => {
  const user = await start()
  answers.new = () => ({ body: { session: 's3' } })
  await user.click(list().getByRole('button', { name: 'tea' }))
  await user.click(await screen.findByRole('button', { name: 'New session' }))
  expect(last()).toEqual({ action: 'new', body: { project: '/tea' } })
  await waitFor(() => expect(streams.at(-1)).toContain('session=s3'))
})

test('a task from outside is shown on its own, and sessions that do something come first', async () => {
  await start()
  const sessions = [
    row({ id: 's1', name: 'Pot', last: 9 }),
    row({ id: 's2', name: 'Lid', last: 8, hasNews: true }),
    row({ id: 's3', name: 'Cup', last: 7, is: 'waiting' }),
    row({ id: 's4', name: 'Bag', last: 6, is: 'working' }),
  ]
  await say({ type: 'hub', hub: { ...HUB, projects: [{ ...HUB.projects![0], sessions }] } })
  const [hub, others] = [...screen.getByRole('main').querySelectorAll('.log > .tree, .log > section > .tree')]
  expect(treeIn(hub)).toEqual([['Agent Hub', ['Cup', 'Bag', 'Lid', 'Pot']]])
  expect(treeIn(others)).toEqual([['AH-5: tea', ['pot']]])
  expect(hub.textContent).toContain('needs your answer, in tea')
})

test('a session at work in another program is counted and shown, but not as one of Agent Hub', async () => {
  const user = await start()
  const overview = () => list().getByRole('button', { name: /^Overview/ }).textContent
  expect(overview()).toBe('Overviewnothing is at work')
  const at = (folder: string, root: string | null, sessions: Row[]) => ({ ...project(folder, root, 60), sessions })
  const own = row({ id: 's1', from: 'claude', name: 'Pot', is: 'idle', elsewhere: 'working' })
  const projects = [
    at('/tea', null, [own, row({ log: 'c0', name: 'Lid' })]),
    at('/tea/cup', '/tea', [row({ log: 'c1', from: 'codex', name: 'Cup', elsewhere: 'working' })]),
    at('/tea/bag', '/tea', [row({ log: 'c2', name: 'Bag' })]),
  ]
  const others = [row({ log: 'c3', from: 'claude', name: 'Milk', folder: '/farm', elsewhere: 'waiting' })]
  const hub = { ...HUB, runs: [], projects, others }
  await say({ type: 'hub', hub })
  expect(overview()).toBe('Overview3 sessions at work')
  const card = within(screen.getByRole('region', { name: 'tea' }))
  card.getByText(/^2 repositories · 2 sessions at work · used/)
  card.getByRole('button', { name: /^cup *1 session at work, used/ })
  card.getByRole('button', { name: /^bag *nothing is at work, used/ })
  const main = screen.getByRole('main')
  expect(treeIn(main.querySelector('.tree')!)).toEqual([['Agent Hub', ['Pot']], 'Milk', 'Cup'])
  expect(main.textContent).toContain('at work in Claude Code, in tea')
  expect(main.textContent).toContain('needs your answer in Claude Code, in farm')
  expect(main.textContent).toContain('at work in Codex, in cup')
  const cup = list().getByRole('button', { name: /^Cup *at work$/ }) // its project is unfolded
  expect(cup.querySelector('.dot.working')).toBeTruthy()
  expect(cup.title).toContain('Now at work in Codex')
  expect(document.title).toBe('Agent Hub') // that program tells itself when it needs an answer
  await user.click(list().getByRole('button', { name: 'tea' }))
  within(screen.getByRole('main')).getByRole('button', { name: /^tea *Project · 2 sessions at work$/ })
  answers.open = () => ({ body: { session: 's2' } })
  await user.click(within(screen.getByRole('main')).getByRole('button', { name: /^Cup.*Session/ }))
  expect(last()).toEqual({ action: 'open', body: { log: 'c1' } })
})

test('the assistant is in all projects, and not in one of them', async () => {
  const user = await start()
  const assistant = row({ id: 's1', name: 'Assistant', folder: '/home/agent-hub/assistant' })
  answers.assistant = () => ({ body: { session: 's1' } })
  await say({ type: 'hub', hub: { ...HUB, assistant } })
  await user.click(list().getByRole('button', { name: /^Assistant/ }))
  const state = { ...CHAT, name: 'Assistant', folder: assistant.folder }
  await say({ type: 'all', items: [], state, files: FILES })
  const main = within(screen.getByRole('main'))
  expect(main.getByText('all projects').title).toBe('/home/agent-hub/assistant')
  main.getByText(/leads the work in all your projects/)
  expect(screen.getByRole('main').textContent).not.toContain('/home/agent-hub')
})

test('a split task is still shown when its session has left the list', async () => {
  await start()
  const old = { ...HUB.runs[0], session: 'an earlier assistant' }
  await say({ type: 'hub', hub: { ...HUB, runs: [old] } })
  const outside = () => screen.queryByRole('heading', { name: /Split tasks from outside/ })?.parentElement
  expect(treeIn(outside()!.querySelector('.tree')!)).toEqual([['AH-5: tea', ['pot']]])
  await say({ type: 'hub', hub: { ...HUB, runs: [{ ...old, session: 's1' }] } })
  expect(outside()).toBeUndefined()
})

test('beside a session is its own tree, and a sub-agent says where it comes from', async () => {
  const step = { kind: 'tool', tool: 'Agent', input: {}, state: 'running' } as const
  const user = await openChat([
    { ...step, id: 'c1', about: 'Look for tea' },
    { ...step, id: 'c9', about: 'Not known yet' },
  ])
  await say({ type: 'hub', hub: busy() })
  const side = () => screen.getByRole('complementary')
  expect(treeIn(side().querySelector('.tree')!)).toEqual([
    [
      'Pot',
      [
        ['AH-5: tea', ['pot']],
        ['Look for tea', ['Look in the kitchen']],
      ],
    ],
  ])
  const steps = within(screen.getByRole('log'))
  expect(steps.getAllByRole('button', { name: 'Open' })).toHaveLength(1)
  await user.click(steps.getByRole('button', { name: 'Open' }))
  await waitFor(() => expect(streams.at(-1)).toContain('session=s1&helper=h1'))
  await user.click(within(side()).getByRole('button', { name: /Look in the kitchen/ }))
  await waitFor(() => expect(streams.at(-1)).toContain('helper=h2'))
  const state = { kind: 'helper', is: 'working', name: inside.name, agent: 'claude', about: inside.about } as const
  await say({ type: 'hub', hub: busy() }, { type: 'all', items: [], state, files: null })
  const path = within(screen.getByRole('navigation', { name: 'Started by' }))
  expect(path.getAllByRole('button').map(one => one.textContent)).toEqual(['Pot', 'Look for tea'])
  expect(screen.queryByLabelText('Message')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull() // that would stop the whole session
  expect(side().querySelector('[aria-current="true"]')?.textContent).toContain('Look in the kitchen')
  expect(list().getByRole('button', { name: /Pot/ }).getAttribute('aria-current')).toBe('true')
  await user.click(path.getByRole('button', { name: 'Pot' }))
  await waitFor(() => expect(streams.at(-1)).toMatch(/session=s1$/))
})

test('many agents that are done are folded away, but never one that is at work', async () => {
  const user = await openChat()
  const many = Array.from({ length: 9 }, (_, number) => ({
    ...{ ...HELPER, id: `h${number}`, name: `Job ${number}` },
    state: number === 8 ? ('working' as const) : ('done' as const),
  }))
  await say({ type: 'hub', hub: busy(many) })
  const jobs = () => within(screen.getByRole('complementary')).getAllByRole('button', { name: /Job/ }).length
  expect(jobs()).toBe(5) // the task is the first of the five
  expect(screen.getByRole('button', { name: /Job 8/ })).toBeTruthy()
  await user.click(screen.getByRole('button', { name: '4 more' }))
  expect(jobs()).toBe(9)
  const done = many.map(one => ({ ...one, state: 'done' as const }))
  const sessions = [row({ id: 's1', name: 'Pot', helpers: done })]
  await user.click(list().getByRole('button', { name: /Overview/ }))
  await say({ type: 'hub', hub: { ...HUB, projects: [{ ...HUB.projects![0], sessions }] } })
  const main = within(screen.getByRole('main'))
  expect(main.queryByRole('button', { name: /Job/ })).toBeNull() // the overview is about what goes on now
  await userEvent.click(main.getByRole('button', { name: '9 not at work' }))
  expect(main.getAllByRole('button', { name: /Job/ })).toHaveLength(9)
})

test('every agent has its name beside its colour', async () => {
  await start()
  const runs = [{ ...HUB.runs[0], parts: [{ ...HUB.runs[0].parts[0], agent: 'codex' as const }] }]
  await say({ type: 'hub', hub: { ...busy(), runs } })
  const marks = [...document.querySelectorAll('.mark')].map(one => `${one.className.split(' ')[1]} ${one.textContent}`)
  expect(marks.every(one => / \w/.test(one))).toBe(true)
  expect(marks).toContain('codex Codex')
  expect(screen.getByRole('button', { name: /pot.*Codex.*Worker/ }).className).toBe('agent codex')
})

/** Open the page of the project, with what is open in it. */
const openProject = async (pulls: object, tickets: object = { backlog: null, lists: [] }) => {
  answers.pulls ??= () => ({ body: pulls })
  answers.tickets ??= () => ({ body: tickets })
  const user = await start()
  await user.click(list().getByRole('button', { name: 'tea' }))
  return user
}
const pull = (number: number, more: Partial<Pull> = {}): Pull => ({
  ...{ number, title: 'AH-5: Warm the pot', address: `https://github.com/me/tea/pull/${number}`, author: 'me' },
  ...{ from: 'feat/pot', into: 'main', last: Date.now() / 1000 - 7200, isDraft: false, hasConflicts: false },
  ...{ checks: 'passed', ...more },
})
const pullsIn = (id: string, open: Pull[], problem: string | null = null) => ({ id, open, isAll: true, problem })
const noPulls = { lists: [] }
const backlog = { system: 'notion', id: 'pot', name: 'Tea tickets' }
const ticketsIn = (id: string, name: string, open: object[], repositories: string[] = []) => ({
  ...{ id, name, repositories, open, isAll: true, problem: null },
})
const ticket = (id: string, name: string, priority: string | null = null) => ({
  ...{ id, name, priority, status: null, address: `https://notion/${id}` },
})

test('the page of a project shows its open pull requests, and opens them on GitHub', async () => {
  const pulls = [pull(7), pull(8, { isDraft: true, checks: null, hasConflicts: true })]
  await openProject({ lists: [{ ...pullsIn('me/tea', pulls), isAll: false }] })
  const part = within(await screen.findByRole('region', { name: 'Pull requests' }))
  expect(calls.find(({ action }) => action === 'pulls')?.body).toEqual({ project: '/tea' })
  const [, ready, draft] = part.getAllByRole('link')
  expect(part.getByRole('link', { name: 'me/tea' }).getAttribute('href')).toBe('https://github.com/me/tea/pulls')
  expect(ready.getAttribute('href')).toBe('https://github.com/me/tea/pull/7')
  expect(ready.getAttribute('target')).toBe('_blank')
  expect(ready.textContent).toContain('✓#7 AH-5: Warm the potready · checks passed · into main · 2 h ago')
  expect(draft.textContent).toContain('draft · no checks · has conflicts · into main')
  part.getByText('There are more on GitHub.')
})

test('a project without GitHub and tickets only offers to choose where its tickets are', async () => {
  await openProject(noPulls)
  const part = within(await screen.findByRole('region', { name: 'Tickets' }))
  await part.findByRole('button', { name: 'Choose where they are' })
  expect(screen.queryByRole('region', { name: 'Pull requests' })).toBeNull()
  expect(part.queryAllByRole('link')).toHaveLength(0)
})

test('the owner picks the list of tickets, and sees what is open in it', async () => {
  const user = await openProject(noPulls)
  const groups = [
    { status: 'In Progress', isLater: false, tickets: [ticket('T-1', 'Warm the pot', 'P1')] },
    { status: 'Backlog', isLater: true, tickets: [ticket('T-2', 'Buy a cup')] },
  ]
  answers.backlogs = () => ({ body: { backlogs: [backlog, { ...backlog, id: 'cup', name: 'Cups' }] } })
  answers.backlog = () => {
    answers.tickets = () => ({ body: { backlog, lists: [ticketsIn('pot', 'Tea tickets', groups)] } })
    return { body: {} }
  }
  const part = within(await screen.findByRole('region', { name: 'Tickets' }))
  await user.click(await part.findByRole('button', { name: 'Choose where they are' }))
  const menu: HTMLSelectElement = await part.findByRole('combobox', { name: 'Where the tickets are' })
  await user.selectOptions(menu, 'Tea tickets')
  expect(calls.filter(({ action }) => action === 'backlog').map(({ body }) => body)).toEqual([
    { project: '/tea', backlog: 'pot' },
  ])
  const first = await part.findByRole('link', { name: /Warm the pot/ })
  expect(first.textContent).toContain('T-1Warm the potP1')
  expect(first.getAttribute('href')).toBe('https://notion/T-1')
  expect(part.getByText('In Progress').closest('details')!.hasAttribute('open')).toBe(true)
  expect(part.getByText('Backlog').closest('details')!.hasAttribute('open')).toBe(false) // it can be long
  expect(part.getAllByRole('heading').map(one => one.textContent?.trim())).toEqual(['TicketsChange', 'Tea tickets'])
  expect(part.queryByRole('combobox')).toBeNull()
})

test('what is not set up yet leads to its button, and is asked again when that is done', async () => {
  const user = await openProject({ needs: 'github' })
  answers.backlogs = () => ({ body: { needs: 'notion' } })
  await user.click(await screen.findByRole('button', { name: 'Choose where they are' }))
  await user.click(await screen.findByRole('button', { name: 'Set up Notion' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Agents' }))
  dialog.getByRole('heading', { name: 'For pull requests and tickets' })
  await user.click(dialog.getByRole('button', { name: 'Close' }))
  screen.getByRole('button', { name: 'Set up GitHub' })
  answers.pulls = () => ({ body: { lists: [pullsIn('me/tea', [])] } })
  const github: Tool = {
    ...{ id: 'github', name: 'GitHub', version: '2.0.0', newest: null, isSignedIn: true, next: null },
    ...{ isBusy: false, said: null },
  }
  await say({ type: 'hub', hub: { ...HUB, tools: [...HUB.tools, github] } })
  await screen.findByText(/None is open in/)
  expect(screen.queryByRole('button', { name: 'Set up GitHub' })).toBeNull()
})

test('the pull requests are asked again when the owner comes back, and not from a hidden window', async () => {
  const asked = () => calls.filter(({ action }) => action === 'pulls').length
  const user = await openProject({ lists: [pullsIn('me/tea', [pull(7)])] })
  await screen.findByRole('link', { name: /#7/ })
  expect(asked()).toBe(1)
  const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  fireEvent.focus(window)
  expect(asked()).toBe(1)
  hidden.mockRestore()
  answers.pulls = () => ({ status: 500, body: { error: 'No network' } })
  fireEvent.focus(window)
  await screen.findByText('No network')
  screen.getByRole('link', { name: /#7/ }) // what was known stays
  answers.pulls = () => ({ body: { lists: [pullsIn('me/tea', [pull(9)])] } })
  fireEvent.focus(window)
  await screen.findByRole('link', { name: /#9/ })
  expect(screen.queryByText('No network')).toBeNull()
  await user.click(list().getByRole('button', { name: /^Overview/ }))
  const before = asked()
  fireEvent.focus(window)
  expect(asked()).toBe(before)
})

/** The places of a project, by name. What is not there cannot be read. */
const places = (all: Record<string, Place>) => {
  answers.read = () => {
    const { name, version } = calls.at(-1)!.body
    const place = all[name as string]
    return place
      ? { body: place.version === version ? { version } : place }
      : { status: 409, body: { error: `There is no ${name}.` } }
  }
}
const folder = (version: string, ...names: string[]): Place => ({
  ...{ version, isAll: true },
  entries: names.map(name => ({ name: name.replace('/', ''), isFolder: name.endsWith('/') })),
})
const placesRead = () => calls.filter(({ action }) => action === 'read').map(({ body }) => body.name)

test('a project shows its files, and reads a folder only when it is opened', async () => {
  const all: Record<string, Place> = {
    ...{
      '': folder('1', 'src/', 'empty/', 'pot.png', 'notes.md', 'tea.bin'),
      src: folder('1', 'deep/', 'a.ts'),
      'tea.bin': { version: '1', problem: 'This file is not text.' },
      empty: folder('1'),
    },
    ...{
      'src/a.ts': { version: '1', text: 'tea\n\npot\n' },
      'pot.png': { version: '1', address: 'data:image/png;base64,x' },
    },
  }
  places(all)
  const user = await openProject(noPulls)
  expect(placesRead()).toEqual([])
  await user.click(screen.getByRole('tab', { name: 'Files' }))
  const files = within(screen.getByRole('navigation', { name: 'Files' }))
  const source = await files.findByRole('button', { name: 'src' })
  expect(placesRead()).toEqual([''])
  screen.getByText('Open a file on the left to look at it.')
  await user.click(source)
  await user.click(await files.findByRole('button', { name: 'a.ts' }))
  expect(placesRead()).toEqual(['', 'src', 'src/a.ts'])
  const text = await screen.findByRole('region', { name: 'src/a.ts' })
  await waitFor(() =>
    expect([...text.querySelectorAll('pre')].map(one => one.textContent)).toEqual(['1\n2\n3', 'tea\n\npot\n']),
  )
  expect(files.getByRole('button', { name: 'a.ts' }).getAttribute('aria-current')).toBe('true')
  await user.click(within(text).getByRole('button', { name: 'Open in VS Code' }))
  expect(calls.at(-1)).toEqual({ action: 'file', body: { project: '/tea', name: 'src/a.ts' } })
  await user.click(files.getByRole('button', { name: 'pot.png' }))
  expect((await screen.findByRole('img', { name: 'pot.png' })).getAttribute('src')).toBe('data:image/png;base64,x')
  await user.click(files.getByRole('button', { name: 'notes.md' }))
  await screen.findByText('There is no notes.md.')
  await user.click(files.getByRole('button', { name: 'tea.bin' }))
  await screen.findByText('This file is not text.')
  await user.click(files.getByRole('button', { name: 'empty' }))
  await files.findByText('This folder is empty.')
  await user.click(source)
  expect(files.queryByRole('button', { name: 'a.ts' })).toBeNull()
  for (const _ of ['notes.md', 'pot.png', 'src/a.ts']) {
    await moved(() => history.back())
  }
  await screen.findByRole('region', { name: 'src/a.ts' })
  cleanup()
  await start() // the window is loaded again
  await screen.findByRole('button', { name: 'a.ts' }) // the folder of the open file is open
  await user.click(screen.getByRole('tab', { name: 'Sessions' }))
  expect(screen.queryByRole('navigation', { name: 'Files' })).toBeNull()
})

test('an open file and its folder follow what an agent changes', async () => {
  const all: Record<string, Place> = { '': folder('1', 'a.txt'), 'a.txt': { version: '1', text: 'tea' } }
  places(all)
  history.replaceState({ shown: { project: '/tea', file: 'a.txt' }, steps: 0 }, '')
  await start()
  await screen.findByText('tea', { selector: 'pre' })
  const before = screen.getByText('tea', { selector: 'pre' })
  Object.assign(all, { '': folder('2', 'a.txt', 'b.txt'), 'a.txt': { version: '2', text: 'pot' } })
  await screen.findByText('pot', { selector: 'pre' }, { timeout: 5000 })
  await screen.findByRole('button', { name: 'b.txt' })
  expect(before.isConnected).toBe(true) // the place in the file stays
  delete all['a.txt']
  await screen.findByText('There is no a.txt.', {}, { timeout: 5000 })
}, 15_000)

test('the page of a project also shows what is open in its repositories', async () => {
  const groups = (id: string, name: string) => [{ status: 'To Do', isLater: false, tickets: [ticket(id, name)] }]
  const tickets = [
    ticketsIn('pot', 'Tea tickets', groups('T-1', 'Warm the pot'), ['cup', 'lid']),
    ticketsIn('bag', 'Bags', []),
  ]
  const others = ['me/lid', 'me/bag'].map(id => pullsIn(id, []))
  await openProject(
    { lists: [pullsIn('me/cup', [pull(7)]), pullsIn('me/tea', [pull(8), pull(9)]), ...others] },
    { backlog: null, lists: tickets },
  )
  const part = within(await screen.findByRole('region', { name: 'Pull requests' }))
  const linksIn = (name: string) =>
    within(part.getByRole('region', { name }))
      .getAllByRole('link')
      .map(one => one.getAttribute('href')?.replace('https://github.com/', ''))
  expect(linksIn('me/cup')).toEqual(['me/cup/pulls', 'me/tea/pull/7'])
  expect(linksIn('me/tea')).toEqual(['me/tea/pulls', 'me/tea/pull/8', 'me/tea/pull/9'])
  expect(part.getByText(/None is open/).textContent).toBe('None is open in me/lid, me/bag.')
  const own = within(await screen.findByRole('region', { name: 'Tickets' }))
  own.getByRole('button', { name: 'Choose where they are' }) // those of the project itself
  const shared = within(own.getByRole('region', { name: 'Tea tickets' }))
  expect(shared.getByRole('heading').textContent).toBe('Tea tickets cup, lid')
  shared.getByRole('link', { name: /Warm the pot/ })
  within(own.getByRole('region', { name: 'Bags' })).getByText('None is open.')
})

test('a list that cannot be read just now keeps what was known, beside the others', async () => {
  await openProject({ lists: [pullsIn('me/tea', [pull(7)]), pullsIn('me/cup', [pull(8)])] })
  await screen.findByRole('link', { name: /#7/ })
  const gone = ['me/tea', 'me/lid', 'me/bag'].map(id => pullsIn(id, [], 'Gone'))
  const lists = [pullsIn('me/cup', [pull(9)]), ...gone]
  answers.pulls = () => ({ body: { lists } })
  for (const _ of [1, 2]) {
    fireEvent.focus(window)
    await screen.findByRole('link', { name: /#9/ })
    const tea = within(screen.getByRole('region', { name: 'me/tea' }))
    tea.getByText('as last seen')
    tea.getByRole('link', { name: /#7/ })
    expect(screen.getByText(/Gone/).textContent).toBe('me/tea, me/lid, me/bag: Gone') // the same reason only once
  }
  answers.pulls = () => ({ body: { lists: [pullsIn('me/tea', [])] } })
  fireEvent.focus(window)
  await screen.findByText(/None is open in/)
  expect(screen.queryByText(/Gone|as last seen/)).toBeNull()
})

test('a list of tickets that cannot be read keeps its tickets, but not what has changed around it', async () => {
  const todo = [{ status: 'To Do', isLater: false, tickets: [ticket('T-1', 'Warm the pot')] }]
  const lists = [ticketsIn('pot', 'Tea tickets', todo, ['cup', 'lid'])]
  const user = await openProject(noPulls, { backlog: null, lists })
  await screen.findByRole('link', { name: /Warm the pot/ })
  const failed = { ...ticketsIn('pot', 'Tea tickets', [], ['cup']), problem: 'No network' }
  const bags = { system: 'notion', id: 'bag', name: 'Bags' }
  answers.tickets = () => ({ body: { backlog: null, lists: [failed] } })
  const part = within(screen.getByRole('region', { name: 'Tickets' }))
  const isKept = async () => {
    const list = within(await part.findByRole('region', { name: 'Tea tickets' }))
    await list.findByText('No network')
    expect(list.getByRole('heading').textContent).toBe('Tea tickets cup') // the lid has another list now
    list.getByRole('link', { name: /Warm the pot/ })
  }
  fireEvent.focus(window)
  await isKept()
  answers.backlogs = () => ({ body: { backlogs: [bags] } })
  answers.backlog = () => {
    answers.tickets = () => ({ body: { backlog: bags, lists: [ticketsIn('bag', 'Bags', []), failed] } })
    return { body: {} }
  }
  await user.click(part.getByRole('button', { name: 'Choose where they are' }))
  await user.selectOptions(await part.findByRole('combobox'), 'Bags')
  await part.findByRole('region', { name: 'Bags' })
  await isKept() // also when the project itself got another list
})

test('a slow answer is waited for, and nothing is asked twice meanwhile', async () => {
  const real = fetch
  const asked = () => calls.filter(({ action }) => action === 'pulls').length
  let goOn = () => {}
  const isSlow = new Promise<void>(resolve => {
    goOn = resolve
  })
  const timers = vi.spyOn(globalThis, 'setInterval')
  const user = await openProject({ lists: [pullsIn('me/tea', [pull(7)])] })
  await screen.findByRole('link', { name: /#7/ })
  const everyMinute = timers.mock.calls.filter(([, after]) => after === 60_000).map(([ask]) => ask as () => void)
  timers.mockRestore()
  expect(everyMinute).toHaveLength(2) // the pull requests and the tickets
  answers.pulls = () => ({ body: { lists: [pullsIn('me/tea', [pull(8)])] } })
  let started = 0
  vi.stubGlobal('fetch', async (...given: Parameters<typeof fetch>) => {
    if (String(given[0]).endsWith('/pulls')) {
      started++
      await isSlow
    }
    return real(...given)
  })
  fireEvent.focus(window)
  everyMinute.forEach(ask => {
    ask()
  })
  await user.click(list().getByRole('button', { name: /^Overview/ }))
  await user.click(list().getByRole('button', { name: 'tea' }))
  await screen.findByRole('link', { name: /#7/ })
  expect([started, asked()]).toEqual([1, 1])
  goOn()
  await screen.findByRole('link', { name: /#8/ })
  fireEvent.focus(window)
  await vi.waitFor(() => expect(started).toBe(2))
})

test('an answer that comes too late does not replace what was read since', async () => {
  const real = fetch
  let goOn = () => {}
  const isSlow = new Promise<void>(resolve => {
    goOn = resolve
  })
  const given: string[] = []
  vi.stubGlobal('fetch', async (...asked: Parameters<typeof fetch>) => {
    const isPulls = String(asked[0]).endsWith('/pulls')
    const project = isPulls ? JSON.parse(String(asked[1]?.body)).project : ''
    project === '/tea' && (await isSlow)
    const answer = await real(...asked)
    isPulls && given.push(project)
    return answer
  })
  const cup = (open: Pull[], problem: string | null = null) => ({ body: { lists: [pullsIn('me/cup', open, problem)] } })
  let answer = cup([pull(8)])
  answers.pulls = () => (calls.at(-1)!.body.project === '/tea' ? cup([pull(7)]) : answer)
  const user = await openProject({})
  const repository = { ...{ name: 'cup', folder: '/tea/cup', root: '/tea', last: 0, problem: null }, sessions: [] }
  await say({ type: 'hub', hub: { ...HUB, projects: [...HUB.projects!, repository] } })
  await user.click(list().getByRole('button', { name: 'cup' }))
  await screen.findByRole('link', { name: /#8/ })
  goOn()
  await vi.waitFor(() => expect(given).toEqual(['/tea/cup', '/tea'])) // the page of the project was left before
  await act(async () => {})
  answer = cup([], 'No network')
  fireEvent.focus(window)
  await screen.findByText(/No network/)
  screen.getByRole('link', { name: /#8/ })
  expect(screen.queryByRole('link', { name: /#7/ })).toBeNull()
})

test('a list of tickets that cannot be read can be changed, and also given up', async () => {
  const user = await openProject(noPulls)
  const part = within(await screen.findByRole('region', { name: 'Tickets' }))
  const kept: unknown[] = []
  answers.backlogs = () => ({ body: { backlogs: [backlog] } })
  answers.backlog = () => {
    kept.push(calls.at(-1)!.body.backlog)
    answers.tickets = () =>
      kept.at(-1)
        ? { body: { backlog, lists: [{ ...ticketsIn('pot', 'Tea tickets', []), problem: 'Could not find it' }] } }
        : { body: { backlog: null, lists: [] } }
    return { body: {} }
  }
  await user.click(await part.findByRole('button', { name: 'Choose where they are' }))
  await user.selectOptions(await part.findByRole('combobox'), 'Tea tickets')
  await part.findByText('Could not find it') // it is kept, and nothing older is shown in its place
  await user.click(await part.findByRole('button', { name: 'Change' }))
  const menu: HTMLSelectElement = await part.findByRole('combobox')
  expect(menu.selectedOptions[0].textContent).toBe('Choose…') // so that every choice is a change
  await user.selectOptions(menu, 'This project has no tickets')
  await part.findByRole('button', { name: 'Choose where they are' })
  expect(kept).toEqual(['pot', ''])
  expect(part.queryByText('Could not find it')).toBeNull()
})

test('a choice is kept before another one can be made', async () => {
  const user = await openProject(noPulls)
  answers.backlogs = () => ({ body: { backlogs: [backlog] } })
  answers.backlog = () => ({ status: 500, body: { error: 'This list of tickets is gone.' } })
  const real = fetch
  let goOn = () => {}
  const isKept = new Promise<void>(resolve => {
    goOn = resolve
  })
  vi.stubGlobal('fetch', async (...asked: Parameters<typeof fetch>) => {
    String(asked[0]).endsWith('/backlog') && (await isKept)
    return real(...asked)
  })
  const part = within(await screen.findByRole('region', { name: 'Tickets' }))
  await user.click(await part.findByRole('button', { name: 'Choose where they are' }))
  await user.selectOptions(await part.findByRole('combobox'), 'Tea tickets')
  await part.findByText('One moment…')
  expect(part.queryByRole('button')).toBeNull()
  expect(part.queryByRole('combobox')).toBeNull()
  goOn()
  await screen.findByText('This list of tickets is gone.')
  await part.findByRole('button', { name: 'Choose where they are' })
})
