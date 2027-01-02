import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { Hub } from '../server/hub.ts'
import { projectOf, search } from '../server/projects.ts'
import { CLAUDE, makeHome, removeHome, until } from './world.ts'

const OLD = CLAUDE.replaceAll('1', 'a') // not the one in which the stand-in answers

let home: string
let hubs: Hub[]

beforeEach(() => {
  ;({ home } = makeHome())
  hubs = []
})
afterEach(() => {
  hubs.forEach(hub => hub.end())
  removeHome(home)
})

const at = (...names: string[]) => path.join(home, ...names)
const folder = (...names: string[]) => {
  fs.mkdirSync(at(...names), { recursive: true })
  return at(...names)
}
const repository = (...names: string[]) => {
  fs.writeFileSync(path.join(folder(...names, '.git'), 'HEAD'), 'ref: refs/heads/main\n')
  return at(...names)
}
const worktree = (of: string, ...names: string[]) => {
  fs.writeFileSync(path.join(folder(...names), '.git'), `gitdir: ${of}/.git/worktrees/${names.at(-1)}\n`)
  return at(...names)
}
const open = async () => {
  const hub = new Hub()
  hubs.push(hub)
  await hub.start()
  return hub
}
/** What the logs hold: each session with its folder, and the repository of that, like list-sessions.py says it. */
const logged = (...sessions: { id: string; folder: string; of?: string; agent?: string }[]) => {
  const last = Date.now() / 1000
  const projects = sessions.map(({ of, ...one }, age) => {
    const all = { agent: 'claude', name: one.id, log: '/log', last: last - age, in_use: false, ...one }
    return { name: '', folder: of ?? one.folder, last, sessions: [all] }
  })
  fs.writeFileSync(at('projects.json'), JSON.stringify({ projects }))
}
/** The sessions by project, and those that are in none. */
const sorted = (hub: Hub) => {
  const { projects, others } = hub.state()
  const names = (rows: typeof others) => rows.map(({ name }) => name)
  return [Object.fromEntries((projects ?? []).map(one => [one.name, names(one.sessions)])), names(others)]
}

test('the repositories up to five levels below are found, and nothing inside them', async () => {
  const shop = folder('shop')
  const found = [repository('shop/milk'), repository('shop/a/b/c/d/deep')]
  repository('shop/milk/inside')
  repository('shop/a/b/c/d/e/deeper')
  repository('shop/node_modules/lib')
  repository('shop/.hidden/lib')
  folder('shop/empty/.git') // makes no repository
  found.push(repository('shop/empty/in-it'))
  worktree(found[0], 'shop/milk-2')
  repository('elsewhere')
  fs.symlinkSync(at('elsewhere'), at('shop/link'))
  const { repositories, problem } = await search(shop)
  assert.deepEqual([repositories.sort(), problem], [found.sort(), null])
  assert.deepEqual(await search(found[0]), { isInWorktree: false, repositories: [], problem: null }) // it is one itself
})

test('a repository whose data is elsewhere counts, too', async () => {
  fs.writeFileSync(path.join(folder('shop/milk'), '.git'), 'gitdir: /data/milk.git\n')
  assert.deepEqual((await search(at('shop'))).repositories, [at('shop/milk')])
})

test('a link in place of the data counts as it does for Git', async () => {
  const milk = repository('milk')
  fs.symlinkSync(path.join(milk, '.git'), path.join(folder('shop/linked'), '.git'))
  fs.symlinkSync(at('nowhere'), path.join(folder('shop/broken'), '.git'))
  const inside = repository('shop/broken/inside')
  assert.deepEqual((await search(at('shop'))).repositories.sort(), [inside, at('shop/linked')])
})

test('a project with too many folders says so, and shows the nearest repositories', async () => {
  const near = repository('shop/milk')
  repository('shop/a/far')
  const { repositories, problem } = await search(at('shop'), 3)
  assert.deepEqual(repositories, [near])
  assert.match(problem ?? '', /too many folders/)
})

test('a repository that cannot be read does not stop the search', async () => {
  const milk = folder('shop/milk')
  fs.writeFileSync(path.join(milk, '.git'), 'gitdir: /data/milk/.git/worktrees/x\n', { mode: 0 })
  for (const place of [milk, at('shop')]) {
    assert.equal((await search(place)).problem, null)
  }
})

test('a folder that is gone says so', async () => {
  const { repositories, problem } = await search(at('nowhere'))
  assert.deepEqual(repositories, [])
  assert.match(problem ?? '', /gone/)
})

test('a session belongs to the smallest project around its folder, and a worktree to its repository', () => {
  const all = ['/src', '/src/tea', '/src/tea/lid', '/trees']
  assert.equal(projectOf('/src/tea/pots', '/src/tea', all), '/src/tea')
  assert.equal(projectOf('/src/notes', '/src/notes', all), '/src')
  assert.equal(projectOf('/src/teapot', '/src/teapot', all), '/src') // not the one whose name starts the same
  assert.equal(projectOf('/src/tea-2', '/src/tea', all), '/src/tea')
  assert.equal(projectOf('/trees/tea-2', '/src/tea', all), '/src/tea')
  assert.equal(projectOf('/trees/cup-2', '/home/cup', all), '/trees') // its repository is in no project
  assert.equal(projectOf('/src/tea/lid', '/src/tea', all), '/src/tea/lid') // a project inside a repository
  assert.equal(projectOf('/home', '/home', all), null)
})

test('the owner adds and removes projects, and the sessions of every program are sorted into them', async () => {
  const shop = folder('shop')
  const milk = repository('shop/milk')
  const other = folder('other')
  logged(
    { id: 'root', folder: shop },
    { id: 'claude', folder: milk },
    { id: 'codex', folder: worktree(milk, 'shop/milk-2'), of: milk, agent: 'codex' },
    { id: 'outside', folder: other },
  )
  const hub = await open()
  await hub.readProjects()
  assert.deepEqual(sorted(hub), [{}, ['root', 'claude', 'codex', 'outside']])
  assert.deepEqual(hub.state().suggested, [shop, other]) // the repository is inside the first
  const before = fs.readdirSync(shop)
  await hub.addProject('~/shop/')
  await hub.addProject(shop) // once is enough
  hub.newSession(milk)
  const all = [{ milk: [null, 'claude', 'codex'], shop: ['root'] }, ['outside']]
  assert.deepEqual(sorted(hub), all)
  assert.deepEqual(
    hub.state().projects?.map(({ folder, root }) => [folder, root]),
    [
      [milk, shop],
      [shop, null],
    ],
  )
  assert.deepEqual(hub.state().suggested, [other])
  const next = await open()
  await next.readProjects()
  assert.deepEqual(sorted(next), [{ ...(all[0] as object), milk: ['claude', 'codex'] }, ['outside']])
  next.removeProject(shop)
  assert.deepEqual(sorted(next), [{}, ['root', 'claude', 'codex', 'outside']])
  assert.deepEqual(fs.readdirSync(shop), before)
  await assert.rejects(next.addProject('~/nowhere'), /There is no folder/)
})

test('a project can be a repository, or hold none', async () => {
  const hub = await open()
  await hub.readProjects()
  await hub.addProject(repository('milk'))
  await hub.addProject(folder('notes'))
  assert.deepEqual(sorted(hub), [{ milk: [], notes: [] }, []])
})

test('a repository that the owner also added itself is there once, and equal names say where they are', async () => {
  const [shop, milk] = [folder('shop'), repository('shop/milk')]
  repository('shop/old/milk')
  const hub = await open()
  await hub.readProjects()
  await hub.addProject(shop)
  await hub.addProject(milk)
  const places = hub.state().projects?.map(({ name, root }) => [name, root])
  assert.deepEqual(places, [
    ['old/milk', shop],
    ['shop', null],
    ['shop/milk', null],
  ])
})

test('a session that was started here in a worktree stays with its repository', async () => {
  const [milk, beside] = [repository('shop/milk'), folder('trees')]
  const tree = worktree(milk, 'trees/milk-2')
  const first = await open()
  await first.addProject(milk)
  await first.addProject(beside)
  const id = first.newSession(path.join(folder('trees/milk-2/app')))
  assert.equal(await first.send(id, 'hello', { trusts: path.join(tree, 'app') }), null)
  const chat = await first.chat(id)
  await until(() => chat.state().is === 'idle' && chat.session.claude)
  await first.readProjects() // its log is not among the latest
  const all = [{ milk: ['hello'], trees: [] }, []]
  assert.deepEqual(sorted(first), all)
  first.end()
  // An earlier Agent Hub saved only the folder.
  const file = at('agent-hub/sessions', id, 'session.json')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), project: tree }))
  const second = await open()
  second.end()
  fs.rmSync(tree, { recursive: true })
  const third = await open()
  logged({ id: CLAUDE, folder: tree, of: beside }) // all that the log tells now
  await third.readProjects()
  assert.deepEqual(sorted(third), all)
})

test('a worktree that the owner added itself keeps its sessions, also those of its folders', async () => {
  const [milk, trees] = [repository('milk'), folder('trees')]
  const [own, other] = [worktree(milk, 'trees/milk-2'), worktree(milk, 'trees/milk-3')]
  logged(
    { id: 'top', folder: own, of: milk },
    { id: 'inside', folder: folder('trees/milk-2/app'), of: milk },
    { id: 'other', folder: folder('trees/milk-3/app'), of: milk },
  )
  const hub = await open()
  await hub.readProjects()
  await hub.addProject(milk)
  await hub.addProject(trees)
  await hub.addProject(own)
  assert.ok(hub.newSession(other))
  assert.deepEqual(sorted(hub), [{ milk: [null, 'other'], trees: [], 'milk-2': ['top', 'inside'] }, []])
})

test('a project is searched again only when that is due or asked for, and once at a time', async () => {
  const shop = folder('shop')
  const hub = await open()
  await hub.addProject(shop)
  await hub.readProjects()
  const names = () => hub.state().projects?.map(({ name }) => name)
  repository('shop/milk')
  await hub.readProjects() // as for each chat that a window opens
  assert.deepEqual(names(), ['shop'])
  await Promise.all([hub.readProjects(true), hub.readProjects(true)])
  assert.deepEqual(names(), ['milk', 'shop'])
  fs.rmSync(at('shop/milk'), { recursive: true })
  await hub.readProjects(true)
  assert.deepEqual(names(), ['shop'])
})

test('the owner moves a session to another project, and that lasts', async () => {
  const [shop, milk, other] = [folder('shop'), repository('shop/milk'), folder('other')]
  logged({ id: OLD, folder: other }, { id: 'pot', folder: milk, agent: 'codex' })
  const first = await open()
  await first.readProjects()
  await first.addProject(shop)
  const claude = first.openLog(OLD)
  const codex = first.openLog('pot')
  const own = first.newSession(milk)
  assert.equal(await first.send(own, 'hello', { trusts: milk }), null)
  const chat = await first.chat(own)
  await until(() => chat.state().is === 'idle')
  first.moveSession(claude, milk) // from outside
  first.moveSession(codex, shop) // from a repository to the project around it
  first.moveSession(own, shop)
  assert.equal(chat.session.folder, milk) // where it works stays the same
  const names = (hub: Hub) => {
    const [projects, others] = sorted(hub)
    assert.deepEqual(others, [])
    return projects
  }
  const all = { milk: [OLD], shop: ['hello', 'pot'] }
  assert.deepEqual(names(first), all)
  first.end()
  const second = await open() // nothing was sent in two of them, so it only knows them from their logs
  await second.readProjects()
  assert.deepEqual(names(second), all)
  const again = second.openLog(OLD)
  assert.deepEqual(names(second), all)
  second.moveSession(again, shop)
  assert.deepEqual(names(second), { milk: [], shop: ['hello', OLD, 'pot'] })
  const made = await second.continueHere(own)
  assert.ok(
    second
      .state()
      .projects?.find(one => one.folder === shop)
      ?.sessions.some(({ id }) => id === made),
  )
  assert.throws(() => second.moveSession(own, other), /no longer in the list/)
  second.removeProject(shop)
  assert.deepEqual(second.state().others.length, 4) // as if it had never been moved
})
