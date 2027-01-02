import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { Attached } from '../server/attached.ts'
import { makeHome, removeHome } from './world.ts'

const TEA = { name: 'list.txt', data: Buffer.from('tea').toString('base64') }
let home: string

beforeEach(() => {
  home = makeHome().home
})
afterEach(() => removeHome(home))

test('files are not saved or removed elsewhere, also when the folder is replaced in between', () => {
  const folder = path.join(home, 'files/attached')
  const other = path.join(home, 'other')
  fs.mkdirSync(other)
  const attached = new Attached(home)
  attached.save(TEA)
  fs.renameSync(folder, path.join(home, 'moved'))
  fs.symlinkSync(other, folder)
  attached.save({ ...TEA, name: 'more.txt' })
  assert.deepEqual([fs.readdirSync(other), fs.readdirSync(path.join(home, 'moved'))], [[], ['list.txt', 'more.txt']])
  for (const name of ['list.txt', 'more.txt']) {
    fs.writeFileSync(path.join(other, name), 'of the owner')
  }
  attached.remove()
  attached.close()
  assert.deepEqual([fs.readdirSync(other), fs.readdirSync(path.join(home, 'moved'))], [['list.txt', 'more.txt'], []])
  assert.throws(() => new Attached(home), /leads to another place/)
})
