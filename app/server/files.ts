// The folders and files of a project, to look at. Nothing here changes a file.
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

import { isInside } from '../../extension/lib/hub.js'
import type { Folder, Place } from '../shared/types.ts'
import { pictureIn } from './pictures.ts'

const MOST = 2000 // entries of one folder
const LARGEST = 1024 * 1024 // of a text
const MOMENT = 100 // milliseconds
const PICTURE = /\.(png|jpe?g|gif|webp)$/i
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants

type Entry = Folder['entries'][number]

/**
 * Where a name in a project leads. It has to be inside one of the projects: a link in one can lead to
 * anything on this computer, and who made it need not be the owner.
 */
export const placeOf = async (project: string, name: string, projects: string[]) => {
  const named = path.join(project, name)
  const place = await fs.realpath(named).catch(() => null)
  if (!place) {
    throw new Error(`There is no ${named}.`)
  }
  const roots = await Promise.all(projects.map(one => fs.realpath(one).catch(() => one)))
  if (!isInside(place, roots)) {
    throw new Error(`${named} leads to ${place}, which is outside your projects.`)
  }
  return place
}

const isFolder = (place: string) =>
  fs.stat(place).then(
    found => found.isDirectory(),
    () => false, // the link leads nowhere
  )

/** What is directly in a folder: first the folders, then the files. */
export const readFolder = async (place: string): Promise<Folder> => {
  const found = (await fs.readdir(place, { withFileTypes: true })).filter(({ name }) => name !== '.git')
  const entries = await Promise.all(
    found.slice(0, MOST).map(async (one): Promise<Entry> => {
      const isLink = one.isSymbolicLink()
      return {
        name: one.name,
        isLink,
        isFolder: isLink ? await isFolder(path.join(place, one.name)) : one.isDirectory(),
      }
    }),
  )
  const order = (a: Entry, b: Entry) =>
    Number(b.isFolder) - Number(a.isFolder) || a.name.localeCompare(b.name, 'en', { numeric: true })
  return { entries: entries.sort(order), isAll: found.length <= MOST }
}

/** The text of a file, or an error that says why it cannot be shown. */
export const readText = async (place: string) => {
  // A pipe would otherwise keep us waiting for somebody who writes into it.
  const file = await fs.open(place, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    if (!(await file.stat()).isFile()) {
      throw new Error(`${place} is not a file.`)
    }
    const data = Buffer.alloc(LARGEST + 1)
    let length = 0
    for (let read = 1; read > 0 && length < data.length; length += read) {
      read = (await file.read(data, length, data.length - length)).bytesRead
    }
    if (length > LARGEST) {
      throw new Error('This file is too large to be shown here.')
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, length))
      if (!text.includes('\0')) {
        return text
      }
    } catch {
      // It is in another form.
    }
    throw new Error('This file is not text.')
  } finally {
    await file.close()
  }
}

/** What is at a place now, or only its version when that is the one that is known. */
export const readPlace = async (place: string, known?: unknown): Promise<Place> => {
  const found = await fs.stat(place)
  // Two changes in the same moment have the same time, so until that is over, the page has to read it again.
  const isSettled = Date.now() - found.ctimeMs > MOMENT
  const version = isSettled ? [found.ino, found.ctimeMs, found.size].join(' ') : randomUUID()
  if (version === known) {
    return { version }
  }
  if (found.isDirectory()) {
    return { version, ...(await readFolder(place)) }
  }
  return { version, ...(found.isFile() && PICTURE.test(place) ? await pictureIn(place) : { text: await readText(place) }) }
}
