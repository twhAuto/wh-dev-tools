import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import files from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'

import { placeOf, readPlace } from '../server/files.ts'
import { makeHome, removeHome } from './world.ts'

let home: string
let project: string
let milk: string // a folder that is in no project

beforeEach(() => {
  ;({ home, project } = makeHome())
  milk = path.join(home, 'milk')
  fs.mkdirSync(milk)
  fs.writeFileSync(path.join(milk, 'secret'), 'secret')
})
afterEach(() => {
  mock.restoreAll()
  removeHome(home)
})

const at = (name: string) => path.join(project, name)
const write = (name: string, text: string | Buffer) => {
  fs.mkdirSync(path.dirname(at(name)), { recursive: true })
  fs.writeFileSync(at(name), text)
  return at(name)
}
const read = (name: string, known?: string) => readPlace(at(name), [project], known)
const names = async () => (await read('')).entries!.map(({ name, isFolder }) => `${name}${isFolder ? '/' : ''}`)

test('a folder shows its folders first, then its files, and nothing of what is inside them', async () => {
  for (const name of ['pot-10.txt', 'pot-2.txt', '.env', 'src/a/b.txt', '.git/HEAD']) {
    write(name, '')
  }
  fs.symlinkSync('src', at('link'))
  fs.symlinkSync('nowhere', at('broken'))
  fs.symlinkSync(milk, at('out'))
  assert.deepEqual(await names(), ['link/', 'src/', '.env', 'broken', 'out', 'pot-2.txt', 'pot-10.txt'])
  assert.equal((await read('')).isAll, true)
})

test('a folder is told again when something in it is new, or a link in it leads to a folder now', async () => {
  const later = path.join(home, 'later')
  write('a.txt', '')
  fs.mkdirSync(later)
  fs.symlinkSync(path.join(later, 'tea'), at('tea'))
  const look = (known?: string) => readPlace(project, [project, later], known)
  const { version } = await look()
  write('a.txt', 'tea') // which changes nothing in the folder
  assert.deepEqual(await look(version), { version })
  fs.mkdirSync(path.join(later, 'tea')) // and neither does this
  const next = await look(version)
  assert.deepEqual(next.entries![0], { name: 'tea', isFolder: true })
  write('b.txt', '')
  assert.equal((await look(next.version)).entries!.length, 3)
})

test('a very large folder says that it does not show all', async () => {
  for (let count = 0; count <= 2000; count++) {
    fs.writeFileSync(at(String(count)), '')
  }
  const { entries, isAll } = await read('')
  assert.deepEqual([entries!.length, isAll], [2000, false])
})

test('only what is inside the projects can be looked at, also through a link', async () => {
  const inside = write('src/a.txt', 'tea')
  fs.symlinkSync(milk, at('out'))
  fs.symlinkSync(inside, at('in'))
  assert.equal(await placeOf(at('in'), [project]), inside)
  assert.equal(await placeOf(project, [project]), project)
  for (const name of ['out', 'out/secret', '../milk/secret', '../tea/../milk', '/../milk']) {
    await assert.rejects(placeOf(at(name), [project]), /outside your projects/, name)
    await assert.rejects(read(name), /outside your projects/, name)
  }
  assert.equal((await readPlace(at('out/secret'), [project, milk])).text, 'secret') // both are the owner's
  await assert.rejects(read('gone'), /There is no/)
  // A project that became a link is not where the owner added it.
  fs.renameSync(project, `${project}-old`)
  fs.symlinkSync(milk, project)
  await assert.rejects(read('secret'), /outside your projects/)
})

test('what is open is read, and not what has its name a moment later', async () => {
  write('src/secret', 'tea')
  const readlink = files.readlink
  mock.method(files, 'readlink', async (name: string) => {
    const place = await readlink(name)
    fs.renameSync(at('src'), at('old'))
    fs.symlinkSync(milk, at('src'))
    return place
  })
  assert.equal((await read('src/secret')).text, 'tea')
  mock.restoreAll()
  await assert.rejects(read('src/secret'), /outside your projects/)
})

test('where a link in a folder leads is asked about what is held, too', async () => {
  fs.mkdirSync(at('src/cup'), { recursive: true })
  fs.symlinkSync('cup', at('src/link'))
  const readlink = files.readlink
  mock.method(files, 'readlink', async (name: string) => {
    const place = await readlink(name)
    if (place === at('src/cup')) {
      fs.renameSync(at('src/cup'), at('cup'))
      fs.symlinkSync(path.join(milk, 'secret'), at('src/cup')) // a file, which would be told as one
    }
    return place
  })
  assert.deepEqual((await read('src')).entries!.find(({ name }) => name === 'link')?.isFolder, true)
  mock.restoreAll()
  const now = (await read('src')).entries!
  assert.ok(now.every(({ isFolder }) => !isFolder))
})

test('what is outside the projects is not even opened', async () => {
  const pipe = path.join(milk, 'pipe')
  execFileSync('mkfifo', [pipe])
  fs.symlinkSync(pipe, at('pipe'))
  const writer = spawn('sh', ['-c', `echo tea > ${pipe}`]) // goes on once somebody opens the pipe
  await wait(100)
  await assert.rejects(read('pipe'), /outside your projects/)
  await assert.rejects(placeOf(at('pipe'), [project]), /outside your projects/)
  await read('')
  await wait(100)
  assert.equal(writer.exitCode, null)
  assert.equal(fs.readFileSync(pipe, 'utf8'), 'tea\n') // it was still waiting
})

test('a text is shown whole, and what is large or not text says so', async () => {
  const limit = 1024 * 1024
  const shown = async (text: string | Buffer, name = 'a.txt') => {
    write(name, text)
    const { text: seen, problem } = await read(name)
    return seen ?? problem
  }
  assert.equal(await shown('Grüner Tee\n🍵'), 'Grüner Tee\n🍵')
  assert.equal(await shown(''), '')
  assert.equal((await shown('a'.repeat(limit)))!.length, limit)
  assert.match((await shown('a'.repeat(limit + 1)))!, /too large/)
  assert.match((await shown(Buffer.from([0x54, 0xe9, 0x65])))!, /not text/)
  assert.match((await shown(Buffer.from([0x7f, 0x45, 0, 1])))!, /not text/)
  assert.match((await shown('not a picture', 'a.png'))!, /is not a PNG/)
  execFileSync('mkfifo', [at('pipe'), at('pipe.png')]) // nobody writes into them
  assert.match((await read('pipe')).problem!, /not a file/)
  assert.match((await read('pipe.png')).problem!, /not a file/)
})

test('a large picture is not read, and is asked about only once', async () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  write('a.PNG', png)
  assert.equal((await read('a.PNG')).address, `data:image/png;base64,${png.toString('base64')}`)
  fs.truncateSync(at('a.PNG'), 20 * 1024 * 1024 + 1)
  await wait(150)
  const before = process.memoryUsage().arrayBuffers
  const { version, problem } = await read('a.PNG')
  assert.match(problem!, /too large/)
  assert.ok(process.memoryUsage().arrayBuffers - before < 1024 * 1024)
  assert.deepEqual(await read('a.PNG', version), { version })
})

test('a file is read again only after a change', async () => {
  const change = (words: string) => {
    write('a.txt', words)
    fs.utimesSync(at('a.txt'), 1000, 1000) // some tools keep the time of a file
  }
  let seen: string | undefined
  for (const words of Array.from({ length: 50 }, (_, place) => ['tea', 'pot'][place % 2])) {
    change(words) // often in the same moment as the one before
    const now = await read('a.txt', seen)
    assert.equal(now.text, words)
    seen = now.version
  }
  await wait(150)
  const { version, ...first } = await read('a.txt')
  assert.deepEqual(first, { text: 'pot' })
  assert.deepEqual(await read('a.txt', version), { version })
  change('tea')
  await wait(150)
  assert.equal((await read('a.txt', version)).text, 'tea')
})
