import assert from 'node:assert/strict'
import fs from 'node:fs'
import files from 'node:fs/promises'
import http from 'node:http'
import type { Socket } from 'node:net'
import path from 'node:path'
import readline from 'node:readline'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'

import { userOf } from '../server/computer.ts'
import { Hub } from '../server/hub.ts'
import { apart } from '../shared/attached.ts'
import { Web } from '../server/web.ts'
import type { Event } from '../shared/types.ts'
import { CLAUDE, makeHome, removeHome, until } from './world.ts'

let home: string
let project: string
let hub: Hub
let web: Web
let key: string

beforeEach(async () => {
  ;({ home, project } = makeHome())
  const pages = path.join(home, 'pages')
  fs.mkdirSync(pages)
  fs.writeFileSync(path.join(pages, 'index.html'), '<h1>Agent Hub</h1>')
  fs.writeFileSync(path.join(home, 'secret.html'), 'secret')
  fs.writeFileSync(path.join(pages, 'index.js.map'), 'secret') // not of a kind that the page needs
  hub = new Hub()
  web = new Web(hub, pages)
  await web.listen(0)
  key = JSON.parse((await post('enter', { code: web.invite().split('#')[1] }, {})).text).key
})
afterEach(() => {
  web.close()
  hub.end()
  removeHome(home)
})

const IMAGE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }

type Reply = { status: number; text: string; headers: http.IncomingHttpHeaders }
/** A request as any program could make it. fetch would not let a test choose the host. */
const request = (method: string, url: string, headers: Record<string, string>, body = '') =>
  new Promise<Reply>((resolve, reject) => {
    const { port } = new URL(web.address)
    const asked = http.request({ host: '127.0.0.1', port, path: url, method, headers }, reply => {
      let text = ''
      reply.on('data', data => {
        text += data
      })
      reply.on('end', () => resolve({ status: reply.statusCode ?? 0, text, headers: reply.headers }))
    })
    asked.on('error', reject)
    asked.end(body)
  })
const signed = () => ({ Authorization: `Bearer ${key}` })
const post = (name: string, body: object, headers: Record<string, string> = signed()) =>
  request('POST', `/api/${name}`, headers, JSON.stringify(body))

/** The events of a window, as they come. */
const listen = async (shown: Record<string, string>) => {
  const end = new AbortController()
  const url = `${web.address}/api/events?${new URLSearchParams(shown)}`
  const reply = await fetch(url, { headers: signed(), signal: end.signal })
  const heard: Event[] = []
  ;(async () => {
    const lines = readline.createInterface({ input: Readable.fromWeb(reply.body as never) })
    for await (const line of lines) {
      heard.push(JSON.parse(line))
    }
  })().catch(() => {})
  return { heard, close: () => end.abort() }
}

test('the page is there for everybody, and can load nothing from elsewhere', async () => {
  const { status, text, headers } = await request('GET', '/', {})
  assert.deepEqual([status, text], [200, '<h1>Agent Hub</h1>'])
  assert.match(String(headers['content-security-policy']), /default-src 'none'.*frame-ancestors 'none'/)
})

test('nothing outside the pages is handed out', async () => {
  for (const url of [
    '/../secret.html',
    '/%2e%2e/secret.html',
    '/..%2fsecret.html',
    '//secret.html',
    '/index.html/..',
    '/nothing.js',
    '/index.js.map',
  ]) {
    const { status, text } = await request('GET', url, {})
    assert.ok(status === 404 || text.includes('<h1>'), url)
    assert.ok(!text.includes('secret'), url)
  }
})

test('without the key, nothing can be read or done', async () => {
  for (const Authorization of ['', 'Bearer ', 'Bearer 1234', `Bearer ${key}0`, key]) {
    assert.equal((await post('new', { project }, { Authorization })).status, 401)
    assert.equal((await request('GET', '/api/events', { Authorization })).status, 401)
  }
  assert.equal((await request('GET', `/api/events?key=${key}`, {})).status, 401)
  assert.equal((await post('new', { project })).status, 200)
})

test('an address works once, and not for long', async t => {
  const code = web.invite().split('#')[1]
  const given = await post('enter', { code }, {})
  assert.equal(JSON.parse(given.text).key, key)
  assert.equal((await post('enter', { code }, {})).status, 401)
  assert.equal((await post('enter', { code: 'guess' }, {})).status, 401)
  const late = web.invite().split('#')[1]
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 61_000 })
  assert.equal((await post('enter', { code: late }, {})).status, 401)
})

test('the key changes with each start', async () => {
  const other = new Web(hub, home)
  await other.listen(0)
  const reply = await fetch(`${other.address}/api/new`, { method: 'POST', headers: signed(), body: '{}' })
  assert.equal(reply.status, 401)
  other.close()
})

test('another user of this computer is refused, even with the address', async t => {
  const code = web.invite().split('#')[1]
  const other = t.mock.method(process as { getuid: () => number }, 'getuid', () => 4242)
  assert.equal((await post('enter', { code }, {})).status, 403)
  other.mock.restore()
  assert.equal((await post('enter', { code }, {})).status, 200)
  delete process.env.WSL_DISTRO_NAME // where an unknown one can be a browser on Windows
  const ends = { remoteAddress: '127.0.0.9', remotePort: 1, localAddress: '127.0.0.1', localPort: 2 }
  assert.equal(userOf(ends as Socket), null)
  t.mock.method(fs, 'readFileSync', () => 'nothing is listed')
  assert.equal((await post('enter', { code: web.invite().split('#')[1] }, {})).status, 403)
})

test('another web page is refused, also when it has the key', async () => {
  const { port, host } = new URL(web.address)
  assert.equal((await post('new', { project }, { ...signed(), Origin: 'https://example.com' })).status, 403)
  assert.equal((await post('new', { project }, { ...signed(), Origin: 'null' })).status, 403)
  assert.equal((await post('new', { project }, { ...signed(), Origin: 'http://127.0.0.1:1' })).status, 403)
  assert.equal((await post('new', { project }, { ...signed(), Host: `example.com:${port}` })).status, 403) // a name that leads here
  assert.equal((await post('new', { project }, { ...signed(), Origin: `http://${host}` })).status, 200)
  const { headers } = await request('OPTIONS', '/api/new', { Origin: 'https://example.com' })
  assert.equal(headers['access-control-allow-origin'], undefined)
})

test('it listens only on this computer', () => {
  assert.equal(new URL(web.address).hostname, '127.0.0.1')
})

test('wrong requests are refused in words', async () => {
  assert.deepEqual(await post('nothing', {}).then(({ status }) => status), 404)
  assert.equal((await post('constructor', {})).status, 404)
  assert.equal((await request('GET', '/api/new', signed())).status, 404)
  assert.equal((await post('send', { session: 'x' })).status, 400)
  assert.equal((await post('new', { project: 7 })).status, 400)
  assert.equal((await request('POST', '/api/new', signed(), 'null')).status, 400)
  assert.equal((await request('POST', '/api/new', signed(), `"${'x'.repeat(33 * 1024 * 1024)}"`)).status, 413)
  assert.equal((await request('POST', '/api/new', signed(), 'oh no')).status, 400)
  const { session } = JSON.parse((await post('new', { project })).text)
  assert.equal((await post('mode', { session, mode: 'bypassPermissions' })).status, 400)
  const gone = await post('new', { project: '/no/such/folder' })
  assert.deepEqual([gone.status, JSON.parse(gone.text).error], [409, 'There is no folder /no/such/folder.'])
})

test('a window hears the list, the chat and what changes in it', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  const { heard, close } = await listen({ session })
  await until(() => heard.length >= 2)
  assert.deepEqual(
    heard.slice(0, 2).map(({ type }) => type),
    ['hub', 'all'],
  )
  assert.equal(hub.windows, 1)
  const first = await post('send', { session, text: 'write' })
  assert.deepEqual(JSON.parse(first.text), { ask: 'trust', folder: project })
  await post('send', { session, text: 'write', trusts: project })
  const items = () => heard.flatMap(event => (event.type === 'items' ? event.items : []))
  const asked = await until(() => items().find(item => item.kind === 'ask'))
  await until(() =>
    heard.some(event => event.type === 'state' && 'mode' in event.state && event.state.is === 'waiting'),
  )
  await post('answer', { session, item: asked.id, answer: { allow: true } })
  await until(() => items().some(item => item.kind === 'tool' && item.state === 'done'))
  const { folder } = hub.files(session)
  fs.writeFileSync(path.join(folder, 'notes.md'), 'Buy milk')
  await until(() => heard.some(event => event.type === 'files' && event.files.notes === 'Buy milk'))
  close()
  await until(() => hub.windows === 0)
})

test('a picture goes to Claude with the words, and comes back to the window', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  const { heard } = await listen({ session })
  const picture = `data:image/png;base64,${'iVBO'.repeat(3_000_000)}` // 9 MB
  const send = (pictures: unknown, words = '') => post('send', { session, text: words, trusts: project, pictures })
  for (const wrong of ['x', [1], ['data:image/svg+xml;base64,PHN2Zz4='], ['https://a.b/c.png'], [`${picture}"`]]) {
    assert.equal((await send(wrong)).status, 400)
  }
  assert.equal((await send([])).status, 400) // neither words nor pictures
  assert.equal((await send([picture], 'hello')).status, 200)
  const mine = () => heard.flatMap(one => (one.type === 'items' ? one.items.filter(({ kind }) => kind === 'you') : []))
  await until(() => mine().length === 1)
  assert.deepEqual(mine()[0], { id: mine()[0].id, kind: 'you', text: 'hello', pictures: [picture] })
  const chat = await hub.chat(session)
  await until(() => chat.state().is === 'idle' && chat.items.some(({ kind }) => kind === 'text')) // it arrived whole
  assert.equal((await send([picture, picture, picture, picture])).status, 413)
})

test('a picture from a tool is only named in the chat, and the window asks for it', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  const { heard, close } = await listen({ session })
  await post('send', { session, text: 'picture', trusts: project })
  const steps = () =>
    heard.flatMap(one => (one.type === 'items' ? one.items.flatMap(item => (item.kind === 'tool' ? [item] : [])) : []))
  const { result, pictures } = await until(() => steps().find(({ state }) => state === 'done'))
  assert.equal(result, 'Small')
  const [file] = pictures!
  assert.deepEqual([path.dirname(file), fs.statSync(file).mode & 0o77], [path.join(home, 'agent-hub/pictures'), 0])
  const ask = async (href: string) => {
    const { status, text } = await post('picture', { session, href })
    return [status, Object.values(JSON.parse(text))[0]]
  }
  assert.deepEqual(await ask(file), [200, 'data:image/png;base64,iVBORw0KGgo='])
  assert.equal((await post('picture', { session, href: file }, {})).status, 401)
  fs.writeFileSync(path.join(project, 'my pot.txt'), 'RIFF....WEBPVP8 ') // its name does not say what it is
  assert.deepEqual(await ask('my%20pot.txt'), [200, `data:image/webp;base64,${btoa('RIFF....WEBPVP8 ')}`])
  fs.writeFileSync(path.join(project, 'a.png'), 'my password')
  assert.deepEqual(await ask('a.png'), [409, `${project}/a.png is not a PNG, JPEG, GIF or WebP picture.`])
  fs.truncateSync(path.join(project, 'a.png'), 21 * 1024 * 1024)
  assert.deepEqual(await ask('a.png'), [409, `${project}/a.png is too large to be shown here.`])
  assert.deepEqual(await ask('gone.png'), [409, `There is no file ${project}/gone.png.`])
  const unknown = `/proc/${process.pid}/maps` // its size is said to be 0
  assert.deepEqual(await ask(unknown), [409, `${unknown} is not a PNG, JPEG, GIF or WebP picture.`])
  for (const other of ['https://example.com/a.png', '//example.com/a.png', '/dev/zero', '.']) {
    assert.equal((await ask(other))[0], 409)
  }
  close()
  hub.end()
  assert.equal(fs.existsSync(file), false) // Claude has it in its log
})

test('an approval for the whole chat is passed on, and only when it was given', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  const chat = await hub.chat(session)
  const given = async (answer: object) => {
    await post('send', { session, text: 'write', trusts: project })
    const asked = await until(() => chat.items.find(item => item.kind === 'ask' && item.isOpen))
    await post('answer', { session, item: asked.id, answer })
    await until(() => chat.state().is === 'idle')
    const item = chat.items.find(({ id }) => id === asked.id)
    return item?.kind === 'ask' && item.answer
  }
  assert.deepEqual(await given({ allow: false, message: 'No tea' }), { allow: false, always: false, message: 'No tea' })
  assert.deepEqual(await given({ allow: true }), { allow: true, always: false, message: '' })
  assert.deepEqual(await given({ allow: true, always: true }), { allow: true, always: true, message: '' })
})

test('any agent can answer in a new session, and one that is unknown cannot', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  const choose = (agent: string, model: unknown = null) => post('model', { session, agent, model })
  assert.equal((await choose('hasOwnProperty')).status, 400)
  assert.deepEqual(JSON.parse((await choose('claude', 'small')).text), { session })
  const window = await listen({ session })
  await until(() => window.heard.some(({ type }) => type === 'all'))
  const { session: next } = JSON.parse((await choose('codex', 'astra')).text)
  await until(() => window.heard.some(event => event.type === 'gone' && event.instead === next))
  window.close()
  await until(() => hub.windows === 0)
  assert.equal(hub.listenerCount('replaced'), 0)
  const { agent, model } = (await hub.chat(next)).state()
  assert.deepEqual([agent, model], ['codex', 'astra'])
  assert.equal((await choose('claude')).status, 409) // the new one took its place
  assert.equal((await post('continue', { session })).status, 409)
})

test('a very long chat still reaches the window, and so does what comes after it', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  const chat = await hub.chat(session)
  chat.items.push({ id: 'long', kind: 'text', text: 'x'.repeat(70 * 1024 * 1024) })
  const { heard, close } = await listen({ session })
  await post('mode', { session, mode: 'plan' })
  await until(() => heard.some(event => event.type === 'state' && 'mode' in event.state && event.state.mode === 'plan'))
  const all = heard.find(event => event.type === 'all')!
  assert.equal((all.items[0] as { text: string }).text.length, 70 * 1024 * 1024)
  close()
})

test('a file is saved for the agent, and never in the place of another one', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  const send = (files: unknown, words = '') => post('send', { session, text: words, trusts: project, files })
  const data = Buffer.from('tea').toString('base64')
  for (const wrong of ['x', [null], [{ name: 'a.txt' }], [{ name: 'a.txt', data: 'not base64!' }], [{ data }]]) {
    assert.equal((await send(wrong)).status, 400)
  }
  const names = ['list.txt', 'list.txt', '../../up.txt', 'C:\\tea\\pot.md', '..', 'a\n- /etc/b', '.env']
  assert.equal(
    (
      await send(
        names.map(name => ({ name, data })),
        'look',
      )
    ).status,
    200,
  )
  const chat = await hub.chat(session)
  const folder = path.join(chat.home, 'files/attached')
  const [mine] = chat.items
  const { text, files } = apart(mine.kind === 'you' ? mine.text : '')
  const saved = ['list.txt', 'list-2.txt', 'up.txt', 'pot.md', 'file', 'b', '.env']
  assert.deepEqual([text, files], ['look', saved.map(name => path.join(folder, name))])
  assert.ok(files.every(file => fs.readFileSync(file, 'utf8') === 'tea'))
  assert.equal(fs.statSync(files[0]).mode & 0o777, 0o600)
  assert.equal(chat.session.name, 'look')
})

test('the assistant stays the same one until a new one is asked for', async () => {
  const open = async (body: object) => JSON.parse((await post('assistant', body)).text).session
  const first = await open({})
  assert.equal(await open({}), first)
  assert.notEqual(await open({ isNew: true }), first)
})

test('every window hears what changes in the list, and a closed one is forgotten', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  const chat = await hub.chat(session)
  const before = [hub.listenerCount('changed'), chat.listenerCount('item'), chat.listenerCount('state')]
  const windows = await Promise.all([listen({ session }), listen({})])
  await until(() => windows.every(({ heard }) => heard.some(({ type }) => type === 'hub')))
  const told = windows.map(({ heard }) => heard.length)
  await until(() => hub.watched.get(session) === 1)
  hub.change()
  await until(() => windows.every(({ heard }, index) => heard.slice(told[index]).some(({ type }) => type === 'hub')))
  windows.forEach(({ close }) => close())
  await until(() => hub.windows === 0 && hub.watched.get(session) === 0)
  assert.deepEqual([hub.listenerCount('changed'), chat.listenerCount('item'), chat.listenerCount('state')], before)
})

test('a window that is gone before its session was read leaves nothing behind', async t => {
  const { session } = JSON.parse((await post('new', { project })).text)
  const chat = await hub.chat(session)
  const before = [hub.listenerCount('changed'), chat.listenerCount('item')]
  let isAsked = false
  let goOn = () => {}
  t.mock.method(hub, 'chat', () => {
    isAsked = true
    return new Promise(resolve => {
      goOn = () => resolve(chat)
    })
  })
  const { port } = new URL(web.address)
  const asked = http.get({ host: '127.0.0.1', port, path: `/api/events?session=${session}`, headers: signed() })
  asked.on('error', () => {})
  await until(() => isAsked)
  asked.destroy()
  await wait(50)
  goOn()
  await wait(50)
  assert.deepEqual([hub.windows, hub.listenerCount('changed'), chat.listenerCount('item')], [0, ...before])
})

test('a window hears what another program does in the session, also what it did while no window was open', async () => {
  const logs = path.join(home, '.claude/projects/tea')
  fs.mkdirSync(logs, { recursive: true })
  const write = (text: string) => {
    const entry = { type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: text } }
    fs.appendFileSync(path.join(logs, `${CLAUDE}.jsonl`), `${JSON.stringify(entry)}\n`)
  }
  const session = hub.newSession(project)
  const chat = await hub.chat(session)
  chat.session.claude = CLAUDE
  write('before')
  const first = await listen({ session })
  const texts = (events: Event[]) =>
    events.flatMap(event => ('items' in event ? event.items.map(item => 'text' in item && item.text) : []))
  await until(() => texts(first.heard).includes('before'))
  write('while open')
  await until(() => texts(first.heard).includes('while open'))
  first.close()
  await until(() => hub.windows === 0)
  write('while closed')
  const second = await listen({ session })
  await until(() => second.heard.some(({ type }) => type === 'all'))
  assert.deepEqual(texts(second.heard.filter(({ type }) => type === 'all')), ['before', 'while open', 'while closed'])
  second.close()
})

test('files that cannot be read for a moment do no harm', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  const notes = path.join(hub.files(session).folder, 'notes.md')
  fs.mkdirSync(path.dirname(notes), { recursive: true })
  fs.writeFileSync(notes, 'Buy milk', { mode: 0 })
  const { heard, close } = await listen({ session })
  await until(() => heard.some(event => event.type === 'all'))
  await wait(1200)
  fs.chmodSync(notes, 0o600)
  await until(() => heard.some(event => event.type === 'files' && event.files.notes === 'Buy milk'))
  close()
})

test('a window shows a worker while it works', async t => {
  const run = path.join(home, 'agent-hub/runs/20270102-120000-ah-5')
  fs.mkdirSync(path.join(run, 'pot'), { recursive: true })
  const start = fs.readFileSync(`/proc/${process.pid}/stat`, 'utf8').split(') ')[1].split(' ')[19]
  const parts = [{ name: 'pot', agent: 'claude', minutes: 20 }]
  fs.writeFileSync(path.join(run, 'plan.json'), JSON.stringify({ ticket: 'AH-5', branch: 'feat/ah-5-pot', parts }))
  fs.writeFileSync(
    path.join(run, 'run.json'),
    JSON.stringify({ result: 'running', process: { pid: process.pid, start } }),
  )
  fs.writeFileSync(path.join(run, 'pot/brief.txt'), 'Make a pot')
  const { heard, close } = await listen({ run: path.basename(run), part: 'pot' })
  const first = await until(() => heard.find(event => event.type === 'all'))
  assert.deepEqual([first.items.length, first.state.kind, first.files], [1, 'worker', null])
  const said = { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'Done' }] } }
  const content = [{ type: 'tool_result', tool_use_id: 't', content: [IMAGE] }]
  const lines = [
    { type: 'assistant', message: { id: 'l', content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }] } },
    { type: 'user', message: { content } },
    said,
  ]
  fs.writeFileSync(path.join(run, 'pot/stdout.log'), lines.map(line => `${JSON.stringify(line)}\n`).join(''))
  const news = await until(() => heard.find(one => one.type === 'items' && JSON.stringify(one.items).includes('Done')))
  const [step] = (news as { items: { pictures?: string[] }[] }).items
  const shown = { run: path.basename(run), part: 'pot' }
  assert.equal((await post('picture', { ...shown, href: step.pictures![0] })).status, 200)
  const made = path.join(run, 'trees/joined/a.png') // where it is when the worker is done
  fs.mkdirSync(path.dirname(made), { recursive: true })
  fs.writeFileSync(made, Buffer.from(IMAGE.source.data, 'base64'))
  assert.equal((await post('picture', { ...shown, href: path.join(run, 'trees/pot/a.png') })).status, 200)
  const gone = await post('picture', { ...shown, part: 'lid', href: made })
  assert.deepEqual([gone.status, JSON.parse(gone.text).error], [409, 'This worker is gone.'])
  close()
  await until(() => hub.windows === 0)
  const read = t.mock.method(files, 'open')
  assert.equal((await post('picture', { ...shown, href: made })).status, 200)
  const names = read.mock.calls.map(one => String(one.arguments[0]))
  assert.ok(!names.some(name => name.endsWith('stdout.log'))) // it can be large, and has all pictures in it
})

test('a window shows a sub-agent of a session while it works', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  await post('send', { session, text: 'long', trusts: project })
  const chat = await hub.chat(session)
  await until(() => chat.session.claude === CLAUDE)
  const logs = path.join(home, '.claude/projects/-tea')
  const log = path.join(logs, CLAUDE, 'subagents/agent-a.jsonl')
  const said = (text: string) => {
    const message = { id: text, content: [{ type: 'text', text }] }
    return `${JSON.stringify({ type: 'assistant', isSidechain: true, message })}\n`
  }
  fs.mkdirSync(path.dirname(log), { recursive: true })
  fs.writeFileSync(path.join(logs, `${CLAUDE}.jsonl`), '')
  fs.writeFileSync(log, said('One'))
  fs.writeFileSync(log.replace('.jsonl', '.meta.json'), '{"description": "Look"}')
  await hub.lookAtAgents()
  const { heard, close } = await listen({ session, helper: 'a' })
  const first = await until(() => heard.find(event => event.type === 'all'))
  assert.deepEqual([first.items.length, first.state.kind, first.state.name], [1, 'helper', 'Look'])
  fs.appendFileSync(log, said('Two'))
  await until(() => heard.some(event => event.type === 'items' && JSON.stringify(event.items).includes('Two')))
  close()
})

test('a window that shows something gone is told so', async () => {
  const { heard, close } = await listen({ session: 'gone' })
  await until(() => heard.some(({ type }) => type === 'gone'))
  close()
  const { session } = JSON.parse((await post('new', { project })).text)
  const gone: Record<string, string>[] = [
    { run: '../..', part: 'x' },
    { session, helper: '../x' },
    { session: 'gone', helper: 'x' },
  ]
  for (const shown of gone) {
    const other = await listen(shown)
    await until(() => other.heard.some(({ type }) => type === 'gone'))
    other.close()
  }
})

test('the files of a project can be read and opened in VS Code, and those around it cannot', async () => {
  const secret = path.join(home, 'secret.html')
  fs.writeFileSync(path.join(project, 'a#1:2.md'), 'tea')
  fs.symlinkSync(secret, path.join(project, 'link'))
  const read = async (more: object, headers?: Record<string, string>) => {
    const { status, text } = await post('read', more, headers)
    return { status, ...JSON.parse(text) }
  }
  assert.equal((await read({ project, name: '' })).error, 'This project is no longer in the list.')
  await hub.addProject(project)
  const { entries } = await read({ project, name: '' })
  assert.deepEqual(
    entries.map(({ name }: { name: string }) => name),
    ['a#1:2.md', 'link'],
  )
  const file = { project, name: 'a#1:2.md' }
  await wait(150) // a file that changed in this moment is read again
  const { text, version } = await read(file)
  assert.equal(text, 'tea')
  assert.deepEqual(await read({ ...file, version }), { status: 200, version })
  assert.equal((await read(file, {})).status, 401)
  assert.equal((await read({ project })).status, 400)
  for (const name of ['link', '../secret.html']) {
    assert.match((await read({ project, name })).error, /outside your projects/)
    assert.equal((await post('file', { project, name })).status, 409)
  }
  // A repository in the project was found, and is a link to somewhere else now.
  const repository = path.join(project, 'cup')
  fs.mkdirSync(path.join(repository, '.git'), { recursive: true })
  fs.writeFileSync(path.join(repository, '.git/HEAD'), 'ref: refs/heads/main')
  fs.writeFileSync(path.join(repository, 'a.md'), 'pot')
  await hub.addProject(project)
  assert.equal((await read({ project: repository, name: 'a.md' })).text, 'pot')
  fs.rmSync(repository, { recursive: true })
  fs.symlinkSync(home, repository)
  for (const name of ['', 'secret.html']) {
    assert.match((await read({ project: repository, name })).error, /outside your projects/)
  }
  assert.equal((await post('file', { project: repository, name: 'secret.html' })).status, 409)
  const opened = path.join(home, 'opened')
  assert.equal(fs.existsSync(opened), false)
  assert.equal((await post('file', file)).status, 200)
  await until(() => fs.existsSync(opened) && fs.readFileSync(opened, 'utf8'))
  assert.equal(fs.readFileSync(opened, 'utf8'), `--goto ${project}/a#1:2.md\n`)
})

test('a link opens a file of the project or of the session in VS Code, and nothing else', async () => {
  const { session } = JSON.parse((await post('new', { project })).text)
  fs.writeFileSync(path.join(project, 'my list.md'), 'tea')
  const opened = path.join(home, 'opened')
  assert.equal((await post('file', { session, href: 'my%20list.md#L7' })).status, 200)
  await until(() => fs.existsSync(opened) && fs.readFileSync(opened, 'utf8'))
  assert.equal(fs.readFileSync(opened, 'utf8'), `--goto ${project}/my list.md:7\n`)
  const gone = await post('file', { session, href: 'gone.md' })
  assert.deepEqual([gone.status, JSON.parse(gone.text).error], [409, `There is no file ${project}/gone.md.`])
  assert.equal((await post('file', { session, href: '/etc' })).status, 409)
})
