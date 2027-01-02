// The folders and files of a project, to look at. Nothing here changes a file.
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'

import { isInside } from '../../extension/lib/hub.js'
import type { Folder, Place } from '../shared/types.ts'
import { LARGEST_PICTURE, addressOf } from './pictures.ts'

const MOST = 2000 // entries of one folder
const LARGEST = 1024 * 1024 // of a text
const MOMENT = 100 // milliseconds
const PICTURE = /\.(png|jpe?g|gif|webp)$/i
const { O_RDONLY, O_NONBLOCK } = constants

/**
 * Open a file or folder that has to be inside one of the roots, and use it. A link in a project can lead to
 * anything on this computer, and who made it need not be the owner. What is open is looked at, and not its
 * name, because that can lead somewhere else a moment later.
 */
const withOpen = async <T>(name: string, roots: string[], use: (file: FileHandle, place: string) => Promise<T>) => {
  // A pipe would otherwise keep us waiting for somebody who writes into it.
  const file = await fs.open(name, O_RDONLY | O_NONBLOCK).catch(error => {
    throw error.code === 'ENOENT' ? new Error(`There is no ${name}.`) : error
  })
  try {
    const place = await fs.readlink(`/proc/self/fd/${file.fd}`)
    if (!isInside(place, roots)) {
      throw new Error(`${name} leads to ${place}, which is outside your projects.`)
    }
    return await use(file, place)
  } finally {
    await file.close()
  }
}

/** Where a name leads, when that is inside one of the roots. */
export const placeOf = (name: string, roots: string[]) => withOpen(name, roots, async (_, place) => place)

/** What is directly in an open folder: first the folders, then the files. */
const readFolder = async (file: FileHandle, roots: string[]): Promise<Folder> => {
  const open = `/proc/self/fd/${file.fd}`
  const leadsToFolder = async (link: string) => {
    const place = await fs.realpath(link)
    return isInside(place, roots) && (await fs.stat(place)).isDirectory()
  }
  const found = (await fs.readdir(open, { withFileTypes: true })).filter(({ name }) => name !== '.git')
  const entries = await Promise.all(
    found.slice(0, MOST).map(async one => ({
      name: one.name,
      isFolder: one.isSymbolicLink()
        ? await leadsToFolder(path.join(open, one.name)).catch(() => false) // it leads nowhere
        : one.isDirectory(),
    })),
  )
  type Entry = (typeof entries)[number]
  const order = (a: Entry, b: Entry) =>
    Number(b.isFolder) - Number(a.isFolder) || a.name.localeCompare(b.name, 'en', { numeric: true })
  return { entries: entries.sort(order), isAll: found.length <= MOST }
}

const textIn = (data: Buffer) => {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    if (!text.includes('\0')) {
      return text
    }
  } catch {
    // It is in another form.
  }
  throw new Error('This file is not text.')
}

/** What an open file holds, or an error that says why it cannot be shown. */
const readFile = async (file: FileHandle, place: string, size: number) => {
  const isPicture = PICTURE.test(place)
  const most = isPicture ? LARGEST_PICTURE : LARGEST
  // Never more than this, also when it grows meanwhile.
  const data = size > most ? null : await buffer(file.createReadStream({ end: most, autoClose: false }))
  if (!data || data.length > most) {
    throw new Error('This file is too large to be shown here.')
  }
  return isPicture ? addressOf(data, place) : { text: textIn(data) }
}

/** What is at a place now, or only its version when that is the one that is known. */
export const readPlace = (name: string, roots: string[], known?: unknown) =>
  withOpen(name, roots, async (file, place): Promise<Place> => {
    const found = await file.stat()
    if (found.isDirectory()) {
      const folder = await readFolder(file, roots)
      // The time of a folder does not say that a link in it leads somewhere else now.
      const version = createHash('sha256').update(JSON.stringify(folder)).digest('hex')
      return version === known ? { version } : { version, ...folder }
    }
    // Two changes in the same moment have the same time, so until that is over, the page has to read it again.
    const isSettled = Date.now() - found.ctimeMs > MOMENT
    const version = isSettled ? [found.ino, found.ctimeMs, found.size].join(' ') : randomUUID()
    if (version === known) {
      return { version }
    }
    if (!found.isFile()) {
      return { version, problem: 'This is not a file.' }
    }
    const read = readFile(file, place, found.size)
    return { version, ...(await read.catch((error: Error) => ({ problem: error.message }))) }
  })
