import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { Hub } from '../server/hub.ts'
import type { Item, Row } from '../shared/types.ts'
import { CLAUDE, hideAgents, makeHome, removeHome, until } from './world.ts'

let home: string
let project: string
let hubs: Hub[]

beforeEach(() => {
  ;({ home, project } = makeHome())
  hubs = []
})
afterEach(() => {
  hubs.forEach(hub => hub.end())
  removeHome(home)
})

const open = async () => {
  const hub = new Hub()
  hubs.push(hub)
  await hub.start()
  return hub
}
/** Start a session in the project, and send a message that the owner trusts the folder for. */
const begin = async (hub: Hub, text: string, folder = project) => {
  const id = hub.newSession(folder)
  assert.equal(await hub.send(id, text, { trusts: folder }), null)
  return { id, chat: await hub.chat(id) }
}
const listed = (sessions: object[]) => {
  const last = Date.now() / 1000
  const all = sessions.map(one => ({
    agent: 'claude',
    name: 'Old',
    folder: project,
    log: '/log',
    last,
    ...one,
  }))
  fs.writeFileSync(
    path.join(home, 'projects.json'),
    JSON.stringify({ projects: [{ name: 'tea', folder: project, last, sessions: all }] }),
  )
}
const rows = (hub: Hub): Row[] => hub.state().others // no project was added here
const texts = (items: Item[]) => items.flatMap(item => ('text' in item ? [item.text] : []))

test('a folder has to be trusted before anything starts in it', async () => {
  const hub = await open()
  const id = hub.newSession(project)
  assert.deepEqual(await hub.send(id, 'hello', {}), { ask: 'trust', folder: project })
  assert.deepEqual(await hub.send(id, 'hello', { trusts: home }), { ask: 'trust', folder: project }) // another one
  assert.equal((await hub.chat(id)).isRunning, false)
  assert.equal(await hub.send(id, 'hello', { trusts: project }), null)
  const inside = path.join(project, 'inside')
  fs.mkdirSync(inside)
  assert.equal(await hub.send(hub.newSession(inside), 'hello', {}), null) // a yes counts for everything inside
  const beside = path.join(home, 'tea-pot')
  fs.mkdirSync(beside)
  assert.deepEqual(await hub.send(hub.newSession(beside), 'hello', {}), { ask: 'trust', folder: beside })
  const link = path.join(project, 'link')
  fs.symlinkSync(beside, link)
  assert.deepEqual(await hub.send(hub.newSession(link), 'hello', {}), { ask: 'trust', folder: beside }) // where it leads
})

test('a folder that Claude Code was told to trust counts, but not the whole home', async () => {
  const projects = { [project]: { hasTrustDialogAccepted: true }, [home]: { hasTrustDialogAccepted: true } }
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects }))
  const hub = await open()
  assert.equal(await hub.send(hub.newSession(project), 'hello', {}), null)
  const other = path.join(home, 'other')
  fs.mkdirSync(other)
  assert.deepEqual(await hub.send(hub.newSession(other), 'hello', {}), { ask: 'trust', folder: other })
  assert.throws(() => hub.newSession(path.join(home, 'nowhere')), /no folder/)
})

test('any number of sessions work at the same time, each in limits of its own', async () => {
  const hub = await open()
  const all = await Promise.all([1, 2, 3, 4].map(() => begin(hub, 'long')))
  await until(() => all.every(({ chat }) => chat.state().is === 'working'))
  assert.equal(hub.busy, 4)
  const given = () => fs.readFileSync(path.join(home, 'started'), 'utf8')
  assert.match(given(), /set-property --runtime agenthubapp\.slice MemoryMax=12G CPUQuota=1600%/)
  for (const { id } of all) {
    await until(() => new RegExp(`--unit=agent-hub-${id}-\\w+\\.scope .*MemoryMax=4G`).test(given()))
  }
})

test('messages go out in the order in which they were written', async () => {
  const hub = await open()
  const id = hub.newSession(project)
  await Promise.all(['hello', 'noise', 'helper'].map(text => hub.send(id, text, { trusts: project })))
  const { items } = await hub.chat(id)
  assert.deepEqual(
    items.flatMap(item => (item.kind === 'you' ? [item.text] : [])),
    ['hello', 'noise', 'helper'],
  )
})

test('a session keeps its name, folder, notes and choices for the next Agent Hub', async () => {
  const first = await open()
  const { id, chat } = await begin(first, 'hello')
  await until(() => chat.state().is === 'idle' && chat.session.claude)
  chat.setMode('plan')
  await until(() => chat.state().mode === 'plan')
  const { folder } = first.files(id)
  fs.writeFileSync(path.join(folder, 'notes.md'), 'Buy milk')
  fs.writeFileSync(path.join(folder, 'list.txt'), 'tea')
  first.end()
  const second = await open()
  listed([])
  await second.readProjects()
  const [row] = rows(second)
  assert.deepEqual([row.id, row.name, row.folder, row.is], [id, 'hello', project, null])
  const { session } = await second.chat(id)
  assert.deepEqual([session.claude, session.mode], [CLAUDE, 'plan'])
  assert.deepEqual(second.files(id), { folder, notes: 'Buy milk', files: [{ name: 'list.txt', size: 3 }] })
})

test('a session that is at work goes on, and the next Agent Hub shows it at once', async () => {
  const first = await open()
  const { id, chat } = await begin(first, 'write')
  await until(() => chat.state().is === 'waiting')
  first.end()
  const second = await open()
  assert.equal(second.chats.get(id)?.state().is, 'waiting')
  assert.equal(second.isAtWork, true)
})

test('a session whose files are damaged does not keep the others from starting', async t => {
  const log = t.mock.method(console, 'error', () => {})
  const first = await open()
  const { id, chat } = await begin(first, 'long')
  await until(() => chat.state().is === 'working')
  const broken = path.join(home, 'agent-hub/sessions/0')
  fs.cpSync(path.join(home, 'agent-hub/sessions', id, 'session.json'), path.join(broken, 'session.json'))
  fs.cpSync(
    path.join(home, 'agent-hub/sessions', id, 'program/process.json'),
    path.join(broken, 'program/process.json'),
  )
  first.end()
  const next = await open()
  assert.equal(next.busy, 1)
  assert.equal(log.mock.callCount(), 1)
})

test('the earlier messages are shown once, also when the program still runs', async () => {
  const logs = path.join(home, '.claude/projects/tea')
  fs.mkdirSync(logs, { recursive: true })
  const write = (time: string, text: string) =>
    fs.appendFileSync(
      path.join(logs, `${CLAUDE}.jsonl`),
      `${JSON.stringify({ type: 'user', timestamp: time, message: { role: 'user', content: text } })}\n`,
    )
  write('2020-01-01T00:00:00Z', 'before')
  const first = await open()
  const { chat } = await begin(first, 'write')
  await until(() => chat.state().is === 'waiting' && chat.session.claude)
  write(new Date(Date.now() + 1000).toISOString(), 'write') // Claude Code writes the same down
  first.end()
  const second = await open()
  const again = await second.chat(chat.session.id)
  assert.deepEqual(texts(again.items), ['before', 'write'])
})

test('an earlier session goes on in its folder, or in the project when that is gone', async () => {
  const sessions = ['a', 'b'].map(letter => CLAUDE.replaceAll('1', letter))
  listed([{ id: sessions[0] }, { id: sessions[1], folder: path.join(home, 'gone') }])
  const hub = await open()
  await hub.readProjects()
  for (const session of sessions) {
    const id = hub.openLog(session)
    const chat = await hub.chat(id)
    assert.deepEqual([chat.session.claude, chat.session.folder, chat.session.name], [session, project, 'Old'])
    assert.equal(hub.openLog(session), id) // the same one
  }
  assert.deepEqual(
    rows(hub).map(({ from }) => from),
    ['claude', 'claude'],
  ) // each is listed once
  assert.throws(() => hub.openLog('unknown'), /no longer in the list/)
})

test('a Claude Code session stays one when it goes on here', async () => {
  const logs = path.join(home, '.claude/projects/tea')
  fs.mkdirSync(logs, { recursive: true })
  fs.writeFileSync(path.join(logs, `${CLAUDE}.jsonl`), '')
  listed([{ id: CLAUDE }])
  const first = await open()
  await first.readProjects()
  const old = await first.chat(first.openLog(CLAUDE))
  assert.deepEqual([old.state().from, old.state().isUntouched], ['claude', true])
  await first.send(old.session.id, 'hello', { trusts: project })
  assert.deepEqual([old.state().from, old.state().isUntouched], ['claude', false])
  const { chat: own } = await begin(first, 'hello')
  await until(() => [old, own].every(chat => chat.state().is === 'idle' && chat.session.claude))
  const kinds = async (hub: Hub) => {
    await hub.readProjects()
    return Object.fromEntries(rows(hub).map(({ id, from }) => [id, from]))
  }
  const right = { [old.session.id]: 'claude', [own.session.id]: null }
  assert.deepEqual(await kinds(first), right)
  first.end()
  assert.deepEqual(await kinds(await open()), right)
  // The first version did not write down where a session was started.
  own.session.claude = CLAUDE.replaceAll('1', 'a')
  fs.writeFileSync(path.join(logs, `${own.session.claude}.jsonl`), '') // newer than the folder of its session
  for (const { session } of [old, own]) {
    const { from, ...saved } = session
    fs.writeFileSync(path.join(home, 'agent-hub/sessions', session.id, 'session.json'), JSON.stringify(saved))
  }
  assert.deepEqual(await kinds(await open()), right)
})

test('a session that is open elsewhere is only taken over after yes', async () => {
  const { pid } = process
  const start = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[19]
  const running = path.join(home, '.claude/sessions')
  fs.mkdirSync(running, { recursive: true })
  fs.writeFileSync(path.join(running, `${pid}.json`), JSON.stringify({ sessionId: CLAUDE, pid, procStart: start }))
  listed([{ id: CLAUDE }])
  const hub = await open()
  await hub.readProjects()
  const id = hub.openLog(CLAUDE)
  assert.deepEqual(await hub.send(id, 'hello', { trusts: project }), { ask: 'elsewhere' })
  assert.equal(await hub.send(id, 'hello', { goesOn: true }), null)
  assert.equal(await hub.send(id, 'hello', {}), null) // it was asked already
  // That one ends, and the session is opened in another one, while the program of this session still runs.
  fs.rmSync(path.join(running, `${pid}.json`))
  const other = spawn('sleep', ['60'])
  const startOther = fs.readFileSync(`/proc/${other.pid}/stat`, 'utf8').split(') ')[1].split(' ')[19]
  const file = { sessionId: CLAUDE, pid: other.pid, procStart: startOther }
  fs.writeFileSync(path.join(running, `${other.pid}.json`), JSON.stringify(file))
  assert.equal((await hub.chat(id)).isRunning, true)
  assert.deepEqual(await hub.send(id, 'hello', {}), { ask: 'elsewhere' })
  other.kill()
})

test('what a session does in another program is in the list, unless it is at work here', async () => {
  const other = spawn('sleep', ['60'])
  const procStart = fs.readFileSync(`/proc/${other.pid}/stat`, 'utf8').split(') ')[1].split(' ')[19]
  const says = (status: string) => {
    fs.mkdirSync(path.join(home, '.claude/sessions'), { recursive: true })
    const one = { sessionId: CLAUDE, pid: other.pid, procStart, status }
    fs.writeFileSync(path.join(home, `.claude/sessions/${other.pid}.json`), JSON.stringify(one))
  }
  listed([{ id: CLAUDE }])
  const hub = await open()
  await hub.readProjects()
  const shown = () => rows(hub).map(({ is, elsewhere }) => [is, elsewhere])
  let changes = 0
  hub.change = () => void changes++
  says('busy')
  await hub.lookElsewhere()
  await hub.lookElsewhere()
  assert.deepEqual([shown(), changes], [[[null, 'working']], 1]) // the windows hear only what is new
  const id = hub.openLog(CLAUDE)
  await hub.chat(id)
  assert.deepEqual(shown(), [['idle', 'working']])
  says('waiting')
  await hub.lookElsewhere()
  assert.deepEqual(shown(), [['idle', 'waiting']])
  await hub.send(id, 'long', { trusts: project, goesOn: true })
  await until(() => rows(hub)[0].is === 'working')
  assert.deepEqual(shown(), [['working', null]])
  other.kill()
})

test('a session that went on in a terminal stays in the list', async () => {
  const hub = await open()
  const { chat } = await begin(hub, 'hello')
  await until(() => chat.state().is === 'idle' && chat.session.claude)
  chat.session.last = 1
  const last = Date.now() / 1000 - 60
  const list = () => rows(hub).map(row => [row.id, row.last])
  listed([{ id: chat.session.claude, last }])
  await hub.readProjects()
  assert.deepEqual(list(), [[chat.session.id, last]])
})

test('what Claude Code said while Agent Hub was away is kept', async () => {
  const first = await open()
  const { id, chat } = await begin(first, 'long')
  const claude = await until(() => chat.session.claude)
  first.end()
  const file = path.join(home, 'agent-hub/sessions', id, 'session.json')
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...read(), claude: null }))
  await open()
  assert.equal(read().claude, claude)
})

test('a session of another program goes on here as a new one, and stays as it is', async () => {
  const earlier = '22222222-2222-4333-8444-555555555555'
  listed([{ id: earlier, name: 'Lid' }])
  const hub = await open()
  await hub.readProjects()
  const old = hub.openLog(earlier)
  const id = await hub.continueHere(old)
  assert.notEqual(id, old)
  assert.equal(await hub.continueHere(old), id) // nothing was sent in it yet
  assert.deepEqual(
    rows(hub)
      .map(row => [row.id, row.from, row.name])
      .sort(),
    [
      ...[
        [old, 'claude', 'Lid'],
        [id, null, 'Lid'],
      ].sort(),
    ],
  )
  await hub.send(id, 'arguments', { trusts: project })
  const chat = await hub.chat(id)
  await until(() => chat.state().is === 'idle' && chat.items.length === 2)
  assert.match(texts(chat.items)[1], new RegExp(`--resume.*${earlier}.*--fork-session`))
  assert.notEqual(await hub.continueHere(old), id)
  await assert.rejects(hub.continueHere('unknown'), /no such session/)
})

test('a Codex session stays one of Codex, and can also go on as a new one of Agent Hub', async () => {
  const log = path.join(home, 'pot.jsonl')
  fs.writeFileSync(log, '')
  fs.writeFileSync(path.join(home, 'codex-turns.json'), '[]')
  listed([{ id: 'pot', agent: 'codex', name: 'Pot', log }])
  const first = await open()
  await first.readProjects()
  assert.deepEqual(
    rows(first).map(row => [row.id, row.log, row.from, row.agent]),
    [[null, 'pot', 'codex', 'codex']],
  )
  const id = first.openLog('pot')
  assert.equal(first.openLog('pot'), id)
  assert.equal(await first.send(id, 'hello', { trusts: project }), null)
  const chat = await first.chat(id)
  await until(() => chat.state().is === 'idle' && chat.items.length === 2)
  assert.deepEqual(
    rows(first).map(row => [row.id, row.from, row.agent]),
    [[id, 'codex', 'codex']],
  )
  first.end()
  const hub = await open()
  await hub.readProjects()
  assert.deepEqual(
    rows(hub).map(row => [row.id, row.from, row.agent]),
    [[id, 'codex', 'codex']],
  )
  const other = spawn('sleep', ['60'], { stdio: ['ignore', fs.openSync(log, 'r'), 'ignore'] })
  await until(() => other.pid && fs.readFileSync(`/proc/${other.pid}/comm`, 'utf8').startsWith('sleep'))
  assert.deepEqual(await hub.send(id, 'hello', {}), { ask: 'elsewhere' })
  other.kill()
  // What is new is one of Agent Hub, with Claude. It is told where the log is.
  const next = await hub.continueHere(id, 'claude')
  await hub.send(next, 'arguments', {})
  const claude = await hub.chat(next)
  await until(() => claude.state().is === 'idle' && claude.items.length === 2)
  assert.match(texts(claude.items)[1], /log is \\"[^"]*pot\.jsonl/)
  assert.match(texts(claude.items)[1], /notes\.md/)
  assert.ok(!texts(claude.items)[1].includes('--resume'))
  assert.deepEqual(
    rows(hub)
      .map(row => [row.id, row.from, row.agent])
      .sort(),
    [
      ...[
        [id, 'codex', 'codex'],
        [next, null, 'claude'],
      ].sort(),
    ],
  )
})

/** Answer the questions of a session until it is done, and return the last words of its agent. */
const answerOf = async (hub: Hub, id: string, text: string) => {
  await hub.send(id, text, { trusts: project })
  const chat = await hub.chat(id)
  await until(() => chat.state().is === 'idle')
  return texts(chat.items).at(-1)!
}

test('any agent can answer in a session of Agent Hub, and a new session asks by itself only when needed', async () => {
  process.env.PATH = `${path.join(import.meta.dirname, 'stubs/acp')}:${process.env.PATH}`
  const hub = await open()
  const first = hub.newSession(project)
  const state = async (id: string) => (await hub.chat(id)).state()
  assert.equal((await state(first)).mode, 'auto')
  assert.equal(await hub.choose(first, 'claude', 'small'), first)
  // Nothing was said yet, so the new one takes its place.
  const second = await hub.choose(first, 'antigravity', 'small')
  await assert.rejects(hub.chat(first), /no such session/)
  ;(await hub.chat(second)).setMode('plan')
  const third = await hub.choose(second, 'grok', null)
  assert.deepEqual([(await state(third)).agent, (await state(third)).mode], ['grok', 'manual']) // it knows no plan
  assert.match(await answerOf(hub, third, 'parameters'), /This session has a folder of its own/)
  await hub.readProjects()
  assert.deepEqual(
    rows(hub).map(({ id, from, agent }) => [id, from, agent]),
    [[third, null, 'grok']],
  )
  await hub.send(third, 'long', {})
  await assert.rejects(hub.choose(third, 'codex', null), /still at work/)
  ;(await hub.chat(third)).stop()
  const last = await hub.chat(third)
  await until(() => last.state().is === 'idle')
})

test('another agent goes on in a new session, and is told where to read what was said', async () => {
  process.env.PATH = `${path.join(import.meta.dirname, 'stubs/acp')}:${process.env.PATH}`
  const hub = await open()
  const grok = await hub.choose(hub.newSession(project), 'grok', null)
  await answerOf(hub, grok, 'hello')
  const codex = await hub.choose(grok, 'codex', 'small')
  const { goesOn, isCopy, name, agent, model } = (await hub.chat(codex)).state()
  assert.deepEqual([goesOn, isCopy, name, agent, model], ['grok', false, 'hello', 'codex', 'small'])
  const [[, { developerInstructions: rules }]] = JSON.parse(await answerOf(hub, codex, 'parameters'))
  const log = /an earlier Grok session.* its log is "([^"]+)"/.exec(rules)![1]
  assert.equal(fs.readFileSync(log, 'utf8'), '## The owner\n\nhello\n\n## The agent\n\nHello')
  // The same agent again starts from a copy, and another one reads the log of Codex.
  assert.equal((await hub.chat(await hub.continueHere(codex))).state().isCopy, true)
  const claude = await hub.choose(codex, 'claude', null)
  assert.match(await answerOf(hub, claude, 'arguments'), /an earlier Codex session.*new-pot\.jsonl/)
  assert.deepEqual(rows(hub), [])
  await hub.readProjects()
  assert.equal(rows(hub).length, 4)
})

test('an agent that cannot tell what was said does not replace what is known with its error', async () => {
  process.env.PATH = `${path.join(import.meta.dirname, 'stubs/acp')}:${process.env.PATH}`
  const first = await open()
  const grok = await first.choose(first.newSession(project), 'grok', null)
  await answerOf(first, grok, 'hello')
  await first.choose(grok, 'codex', null)
  first.end()
  const folder = path.join(home, 'agent-hub/sessions', grok)
  const known = fs.readFileSync(path.join(folder, 'chat.md'), 'utf8')
  fs.rmSync(path.join(home, 'acp-session')) // what Grok itself keeps of the session
  const second = await open()
  await assert.rejects(second.choose(grok, 'codex', null), /Grok could not tell what was said/)
  assert.equal(fs.readFileSync(path.join(folder, 'chat.md'), 'utf8'), known)
})

test('a session of another program stays with its agent', async () => {
  listed([{ id: 'pot', agent: 'codex', name: 'Pot', log: '/logs/pot' }])
  const hub = await open()
  await hub.readProjects()
  const id = hub.openLog('pot')
  await assert.rejects(hub.choose(id, 'claude', null), /stays one/)
  assert.equal(await hub.choose(id, 'codex', 'small'), id)
})

test('the assistant stays the assistant with another agent', async () => {
  fs.mkdirSync(path.join(home, 'agent-hub'))
  fs.writeFileSync(path.join(home, 'agent-hub/app.json'), JSON.stringify({ assistantFolder: project }))
  const hub = await open()
  const id = hub.openAssistant(false)
  const next = await hub.choose(id, 'codex', null)
  assert.equal(hub.openAssistant(false), next)
  assert.match(await answerOf(hub, next, 'parameters'), /You are the assistant of Agent Hub/)
  const last = await hub.choose(next, 'claude', null)
  assert.deepEqual([hub.openAssistant(false), rows(hub)], [last, []])
})

test('an agent that is not installed says so, and the message and its files come back', async () => {
  hideAgents(home)
  const hub = await open()
  const id = await hub.choose(hub.newSession(project), 'grok', null)
  const files = [{ name: 'list.txt', data: 'dGVh' }]
  await assert.rejects(hub.send(id, 'hello', { trusts: project, files }), /Grok is not installed/)
  const { items, home: folder } = await hub.chat(id)
  assert.deepEqual([items, fs.readdirSync(path.join(folder, 'files/attached'))], [[], []])
})

test('a link that an agent made does not lead the files of the owner elsewhere', async () => {
  const hub = await open()
  const id = hub.newSession(project)
  await answerOf(hub, id, 'hello')
  const other = path.join(home, 'other')
  fs.mkdirSync(other)
  fs.symlinkSync(other, path.join((await hub.chat(id)).home, 'files/attached'))
  const files = [{ name: 'list.txt', data: 'dGVh' }]
  await assert.rejects(hub.send(id, 'look', { files }), /leads to another place/)
  assert.deepEqual(fs.readdirSync(other), [])
})

test('only the agent that is at work cannot be updated', async () => {
  fs.writeFileSync(path.join(home, 'codex-turns.json'), '[]')
  listed([{ id: 'pot', agent: 'codex', name: 'Pot', log: '/logs/pot' }])
  const hub = await open()
  await hub.readProjects()
  const id = hub.openLog('pot')
  await hub.send(id, 'long', { trusts: project })
  const chat = await hub.chat(id)
  await until(() => chat.items.length === 2)
  await assert.rejects(hub.pressTool('codex'), /at work/)
  await hub.pressTool('claude')
  assert.equal(chat.state().is, 'working')
  chat.stop()
  await until(() => chat.state().is === 'idle')
  await hub.pressTool('codex')
  await until(() => !chat.isRunning) // the next message starts the new version
})

/** The folder after an option, and those that follow it. */
const foldersIn = (said: string) => {
  const given: string[] = JSON.parse(said)
  const first = given.indexOf('--add-dir') + 1
  return given.slice(first, given.indexOf('--allowedTools'))
}

test('the assistant has a folder of its own, and works in the projects that the owner trusts', async () => {
  const [cups, lids] = ['cups', 'lids'].map(name => path.join(home, name))
  fs.mkdirSync(cups)
  fs.mkdirSync(lids)
  listed([])
  const hub = await open()
  await begin(hub, 'hello') // which needs the trust of the owner
  for (const folder of [project, cups]) {
    await hub.addProject(folder)
  }
  const id = hub.openAssistant(false)
  const { session, home: folder } = await hub.chat(id)
  assert.equal(session.folder, path.join(home, 'agent-hub/assistant'))
  const said = await answerOf(hub, id, 'arguments') // without a question, because Agent Hub made the folder
  assert.deepEqual(foldersIn(said), [path.join(folder, 'files'), project])
  assert.match(said, new RegExp(`The owner's projects[^"]*- ${project}[^"]*- ${cups}`)) // it can ask about this one
  const other = hub.newSession(project)
  assert.deepEqual(foldersIn(await answerOf(hub, other, 'arguments')).length, 1) // no other session gets them
  const codex = await hub.choose(id, 'codex', null)
  const heard: { config?: Record<string, string[]> }[] = JSON.parse(await answerOf(hub, codex, 'parameters')).flat()
  const writable = heard.flatMap(one => one.config?.['sandbox_workspace_write.writable_roots'] ?? [])
  assert.deepEqual(writable.slice(1), [project])
  await hub.readProjects()
  const listedIn = hub.state().projects!.map(({ sessions }) => sessions.map(one => one.id))
  assert.ok(listedIn.flat().includes(other) && !listedIn.flat().includes(codex)) // it is in no project
})

test('the assistant hears with the next message which projects there are now', async () => {
  const cups = path.join(home, 'cups')
  fs.mkdirSync(cups)
  const hub = await open()
  await begin(hub, 'hello')
  await hub.addProject(project)
  const id = hub.openAssistant(false)
  const given = async () => foldersIn(await answerOf(hub, id, 'arguments')).slice(1)
  assert.deepEqual(await given(), [project])
  const { pid } = JSON.parse(fs.readFileSync(path.join(hub.chats.get(id)!.home, 'program/process.json'), 'utf8'))
  assert.deepEqual(await given(), [project])
  const same = JSON.parse(fs.readFileSync(path.join(hub.chats.get(id)!.home, 'program/process.json'), 'utf8'))
  assert.equal(same.pid, pid) // nothing has changed
  await hub.addProject(cups)
  await begin(hub, 'hello', cups)
  assert.deepEqual(await given(), [project, cups])
  hub.removeProject(project)
  assert.deepEqual(await given(), [cups])
  // The name of a project leads to another folder now.
  const lids = path.join(home, 'lids')
  fs.mkdirSync(lids)
  fs.renameSync(cups, `${cups}-old`)
  fs.symlinkSync(lids, cups)
  assert.deepEqual(await given(), [])
  fs.rmSync(cups)
  assert.deepEqual(await given(), [])
})

test('a program that starts anew does not follow a folder that leads somewhere else now', async () => {
  const [cups, lids] = ['cups', 'lids'].map(name => path.join(home, name))
  fs.mkdirSync(cups)
  const hub = await open()
  await begin(hub, 'hello')
  const id = hub.openAssistant(false)
  const { session } = await hub.chat(id)
  await answerOf(hub, id, 'hello')
  fs.renameSync(session.folder, `${session.folder}-old`)
  fs.symlinkSync(cups, session.folder)
  await hub.addProject(project) // for which the program starts anew
  assert.deepEqual(await hub.send(id, 'hello', {}), { ask: 'trust', folder: cups })
  assert.equal(await hub.send(id, 'hello', { trusts: cups }), null)
  assert.equal(session.folder, cups)
  // The same when nothing else has changed: the program that runs is still in the old folder.
  const chat = await hub.chat(id)
  const idle = () => until(() => chat.state().is === 'idle')
  const worksIn = () => {
    const { pid } = JSON.parse(fs.readFileSync(path.join(chat.home, 'program/process.json'), 'utf8'))
    return fs.readlinkSync(`/proc/${pid}/cwd`)
  }
  await idle()
  assert.equal(worksIn(), cups)
  fs.renameSync(cups, `${cups}-old`)
  fs.symlinkSync(project, cups)
  assert.equal(await hub.send(id, 'hello', {}), null) // the owner trusts this one
  await idle()
  assert.deepEqual([session.folder, worksIn()], [project, project])
  // Also when it changes after the question.
  chat.close()
  await until(() => !chat.isRunning)
  fs.renameSync(project, lids)
  fs.symlinkSync(lids, project)
  await assert.rejects(chat.send('hello'), /leads to another folder/)
})

test('a link in the place of the folder of the assistant is trusted by nobody', async () => {
  fs.mkdirSync(path.join(home, 'agent-hub'))
  fs.symlinkSync(project, path.join(home, 'agent-hub/assistant'))
  const hub = await open()
  for (const id of [hub.openAssistant(false), hub.newSession(project)]) {
    assert.deepEqual(await hub.send(id, 'hello', {}), { ask: 'trust', folder: project })
  }
})

test('there is one assistant, and a new one only when the old one is done', async () => {
  fs.mkdirSync(path.join(home, 'agent-hub'))
  fs.writeFileSync(path.join(home, 'agent-hub/app.json'), JSON.stringify({ assistantFolder: project }))
  const hub = await open()
  const id = hub.openAssistant(false)
  assert.equal(hub.openAssistant(false), id)
  await hub.send(id, 'arguments', { trusts: project })
  const chat = await hub.chat(id)
  await until(() => chat.items.length === 2)
  assert.match(texts(chat.items)[1], /assistant of Agent Hub/)
  assert.equal(hub.state().assistant?.id, id)
  assert.deepEqual(rows(hub), [])
  await hub.send(id, 'long', {})
  assert.throws(() => hub.openAssistant(true), /still at work/)
  chat.stop()
  await until(() => chat.state().is === 'idle')
  const next = hub.openAssistant(true)
  assert.notEqual(next, id)
  await hub.send(next, 'hello', {})
  hub.end()
  assert.equal((await open()).openAssistant(false), next)
})

test('a session has news when it is done and no window shows it', async () => {
  const hub = await open()
  listed([])
  await hub.readProjects()
  const { id, chat } = await begin(hub, 'hello')
  await until(() => rows(hub)[0].hasNews)
  hub.seen(id, 1)
  assert.equal(rows(hub)[0].hasNews, false)
  await hub.send(id, 'hello', {})
  await until(() => chat.items.length === 4 && chat.state().is === 'idle')
  assert.equal(rows(hub)[0].hasNews, false)
})

test('when the earlier sessions cannot be read, the list says why', async () => {
  fs.writeFileSync(path.join(home, 'projects.json'), 'oh no')
  const hub = await open()
  await hub.readProjects()
  assert.match(hub.state().problem ?? '', /JSON/)
})

test('Claude Code is not updated while a session is at work', async () => {
  const hub = await open()
  const { chat } = await begin(hub, 'long')
  await until(() => chat.state().is === 'working')
  await assert.rejects(hub.pressTool('claude'), /at work/)
})

test('it looks by itself at the agents, their use, their models and the split tasks', async t => {
  hideAgents(home)
  t.mock.method(globalThis, 'fetch', async () => new Response('{"latest": "9.9.9"}'))
  const run = path.join(home, 'agent-hub/runs/20270102-120000-ah-5')
  fs.mkdirSync(run, { recursive: true })
  const start = fs.readFileSync(`/proc/${process.pid}/stat`, 'utf8').split(') ')[1].split(' ')[19]
  const parts = [{ name: 'pot', agent: 'codex', minutes: 20 }]
  fs.writeFileSync(path.join(run, 'plan.json'), JSON.stringify({ ticket: 'AH-5', branch: 'feat/ah-5-pot', parts }))
  fs.writeFileSync(
    path.join(run, 'run.json'),
    JSON.stringify({ result: 'running', process: { pid: process.pid, start } }),
  )
  const hub = await open()
  const chat = await hub.chat(hub.newSession(project))
  let told = 0
  hub.on('changed', () => told++)
  assert.equal(hub.isAtWork, true) // it does not know the agents yet
  hub.watch()
  const tool = (id: string) => hub.state().tools.find(one => one.id === id)
  await until(() => !hub.isAtWork && hub.state().usage.length === 1 && hub.state().runs.length === 1)
  await until(() => chat.models.length === 2)
  await until(() => hub.state().models.codex?.length === 2)
  assert.deepEqual(Object.keys(hub.state().models).sort(), ['claude', 'codex']) // those that are installed
  assert.deepEqual(
    [hub.state().usage[0].agent, tool('codex')?.version, tool('grok')?.version],
    ['Codex', '0.100.0', null],
  )
  await until(() => told > 0)
  // The worker is Codex, so only Claude Code can be updated.
  await assert.rejects(hub.pressTool('codex'), /at work/)
  await hub.pressTool('claude')
  assert.equal(tool('claude')?.version, '9.9.9')
})

test('split tasks and sub-agents belong to the session that started them', async () => {
  const hub = await open()
  const { id, chat } = await begin(hub, 'hello')
  await until(() => chat.session.claude === CLAUDE && chat.state().is === 'idle')
  const logs = path.join(home, '.claude/projects/-tea')
  const folder = path.join(logs, CLAUDE, 'subagents')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(logs, `${CLAUDE}.jsonl`), '')
  fs.writeFileSync(path.join(folder, 'agent-a.jsonl'), '')
  fs.writeFileSync(path.join(folder, 'agent-a.meta.json'), '{"description": "Look", "finished": true}')
  for (const [name, session] of [
    ['20270102-120000-ah-5', CLAUDE],
    ['20270102-110000-ah-4', 'another session'],
    ['20270102-100000-ah-3', null],
    ['20270102-090000-ah-2', id], // how the session of another agent is named
  ] as const) {
    const run = path.join(home, 'agent-hub/runs', name)
    fs.mkdirSync(run, { recursive: true })
    fs.writeFileSync(
      path.join(run, 'plan.json'),
      JSON.stringify({ ticket: 'AH-5', branch: 'feat/ah-5-pot', parts: [] }),
    )
    fs.writeFileSync(path.join(run, 'run.json'), JSON.stringify({ result: 'joined', session }))
  }
  listed([])
  await hub.readProjects()
  await hub.lookAtAgents()
  assert.deepEqual(
    hub.state().runs.map(({ session }) => session),
    [id, null, null, id],
  )
  assert.deepEqual([rows(hub)[0].id, rows(hub)[0].helpers[0].name], [id, 'Look'])
  assert.equal((await hub.subAgent(id, 'a'))?.state().name, 'Look')
  assert.equal(await hub.subAgent(id, 'b'), null)
})

test('nothing looks any more after the end, also when a look was not done yet', async t => {
  const hub = await open()
  let looks = 0
  let answer = () => {}
  t.mock.method(hub, 'lookAtAgents', () => {
    looks++
    return new Promise<void>(resolve => {
      answer = resolve
    })
  })
  for (const name of ['checkTools', 'readProjects', 'readUsage', 'readModels'] as const) {
    t.mock.method(hub, name, async () => {})
  }
  const timers = t.mock.timers
  timers.enable({ apis: ['setTimeout'] })
  hub.watch()
  timers.tick(1)
  assert.equal(looks, 1)
  hub.end()
  answer()
  await new Promise(resolve => setImmediate(resolve))
  timers.tick(60_000)
  assert.equal(looks, 1)
})
