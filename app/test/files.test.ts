import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { placeOf, readFolder, readText } from '../server/files.ts'
import { makeHome, removeHome } from './world.ts'

let home: string
let project: string

beforeEach(() => {
  ;({ home, project } = makeHome())
})
afterEach(() => removeHome(home))

const write = (name: string, text: string | Buffer) => {
  const file = path.join(project, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

test('a folder shows its folders first, then its files, and nothing of what is inside them', async () => {
  for (const name of ['pot-10.txt', 'pot-2.txt', '.env', 'src/a/b.txt', '.git/HEAD']) {
    write(name, '')
  }
  fs.symlinkSync('src', path.join(project, 'link'))
  fs.symlinkSync('nowhere', path.join(project, 'broken'))
  const { entries, isAll } = await readFolder(project)
  const seen = entries.map(({ name, isFolder, isLink }) => `${name}${isFolder ? '/' : ''}${isLink ? '@' : ''}`)
  assert.deepEqual([seen, isAll], [['link/@', 'src/', '.env', 'broken@', 'pot-2.txt', 'pot-10.txt'], true])
})

test('a very large folder says that it does not show all', async () => {
  for (let count = 0; count <= 2000; count++) {
    fs.writeFileSync(path.join(project, String(count)), '')
  }
  const { entries, isAll } = await readFolder(project)
  assert.deepEqual([entries.length, isAll], [2000, false])
})

test('only what is inside the projects can be looked at, also through a link', async () => {
  const [inside, other] = [write('src/a.txt', 'tea'), path.join(home, 'milk')]
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(other, 'secret'), '')
  fs.symlinkSync(other, path.join(project, 'out'))
  fs.symlinkSync(inside, path.join(project, 'in'))
  assert.equal(await placeOf(project, 'in', [project]), inside)
  assert.equal(await placeOf(project, '', [project]), project)
  for (const name of ['out', 'out/secret', '../milk/secret', '../tea/../milk', '/../milk']) {
    await assert.rejects(placeOf(project, name, [project]), /outside your projects/, name)
  }
  assert.equal(await placeOf(project, 'out/secret', [project, other]), path.join(other, 'secret')) // both are the owner's
  await assert.rejects(placeOf(project, 'gone', [project]), /There is no/)
})

test('a text is shown whole, and what is large or not text says so', async () => {
  const limit = 1024 * 1024
  assert.equal(await readText(write('a.txt', 'Grüner Tee\n🍵')), 'Grüner Tee\n🍵')
  assert.equal(await readText(write('empty', '')), '')
  assert.equal((await readText(write('full', 'a'.repeat(limit)))).length, limit)
  await assert.rejects(readText(write('large', 'a'.repeat(limit + 1))), /too large/)
  await assert.rejects(readText(write('latin', Buffer.from([0x54, 0xe9, 0x65]))), /not text/)
  await assert.rejects(readText(write('program', Buffer.from([0x7f, 0x45, 0, 1]))), /not text/)
})

test('what is no file does not keep the app waiting', async () => {
  const pipe = path.join(project, 'pipe')
  execFileSync('mkfifo', [pipe])
  await assert.rejects(readText(pipe), /is not a file/)
  await assert.rejects(readText(project), /is not a file|EISDIR/)
})
