// The pictures in a chat. A session can hold far more of them than fits into the memory, so each one that a
// tool answered with is put into a file, and the chat only names it. The page asks for what is in sight.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'

import { findFile } from './computer.ts'
import { root } from './settings.ts'

export const LARGEST_PICTURE = 20 * 1024 * 1024
/** How each kind of picture that the page shows begins, in hex. */
const BEGINNINGS: [type: string, beginning: RegExp][] = [
  ['png', /^89504e470d0a1a0a/],
  ['jpeg', /^ffd8ff/],
  ['gif', /^474946383[79]61/],
  ['webp', /^52494646.{8}57454250/],
]

const folder = () => path.join(root(), 'pictures')

/** Put a picture that came as an address into a file, and return the name of that. */
export const keepPicture = (address: string) => {
  const data = Buffer.from(address.slice(address.indexOf(',') + 1), 'base64')
  const file = path.join(folder(), createHash('sha256').update(data).digest('hex')) // the same one is there once
  try {
    fs.mkdirSync(folder(), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      console.error(error) // the page says that it is missing, and the chat goes on
    }
  }
  return file
}

/** The agents have the pictures in their logs, from which the next Agent Hub takes what it shows. */
export const forgetPictures = () => fs.rmSync(folder(), { recursive: true, force: true })

/** The picture that a file holds, as an address that holds all of it. */
export const addressOf = (data: Buffer, file: string) => {
  const beginning = data.toString('hex', 0, 12)
  const type = BEGINNINGS.find(([, one]) => one.test(beginning))?.[0]
  if (!type) {
    throw new Error(`${file} is not a PNG, JPEG, GIF or WebP picture.`)
  }
  return { address: `data:image/${type};base64,${data.toString('base64')}` }
}

/** A picture that the chat names. A short name is in one of the folders. */
export const readPicture = async (href: string, folders: string[]) => {
  const { file } = findFile(href, folders)
  // Never more than this, whatever the size of the file is said to be.
  const data = await buffer(fs.createReadStream(file, { end: LARGEST_PICTURE }))
  if (data.length > LARGEST_PICTURE) {
    throw new Error(`${file} is too large to be shown here.`)
  }
  return addressOf(data, file)
}
