// Pictures and other files that the owner adds to a message.

/** A picture goes to the agent as one. Any other file is saved for it, and comes here in base64. */
export type Attachment = { name: string; picture: string } | { name: string; data: string }

const READABLE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] // by every agent
const EDGE = 2000 // pixels; Claude makes larger ones smaller, and refuses them when a session has many
const LARGE = 3 * 1024 * 1024
const MOST = 20 * 1024 * 1024 // a message with its files has to fit into one request

const toAddress = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

/** The picture as an address that holds all of it, in a size and kind that the agents can read. */
const readPicture = async (file: File, picture: ImageBitmap) => {
  const { width, height } = picture
  const scale = Math.min(1, EDGE / Math.max(width, height))
  if (scale === 1 && file.size <= LARGE && READABLE.includes(file.type)) {
    return toAddress(file)
  }
  const canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale))
  canvas.getContext('2d')?.drawImage(picture, 0, 0, canvas.width, canvas.height)
  return toAddress(await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 }))
}

export const read = async (file: File): Promise<Attachment> => {
  const { name } = file
  const picture = file.type.startsWith('image/') ? await createImageBitmap(file).catch(() => null) : null
  if (picture) {
    return { name, picture: await readPicture(file, picture) }
  }
  if (file.size > MOST) {
    throw new Error(`${name} is too large to attach. Write in your message where it is instead.`)
  }
  const address = await toAddress(file).catch(() => {
    throw new Error(`${name} could not be read. A folder cannot be attached.`)
  })
  return { name, data: address.split(',')[1] ?? '' }
}

/** The files among what was copied. Text that an office program copies has a picture of itself beside it. */
export const copied = (data: DataTransfer) => (data.getData('text/plain') ? [] : [...data.files])

const TEXT = 'agent-hub-draft-'
const drafts = new Map<string, Attachment[]>() // by session; too large for sessionStorage

const reading = new Map<string, Promise<unknown>>() // by session, until its files are attached

/** Files are being read for the draft of a session. */
export const keepReading = (session: string, files: Promise<unknown>) => {
  const all = Promise.allSettled([reading.get(session), files]).then(() => {
    if (reading.get(session) === all) {
      reading.delete(session)
    }
  })
  reading.set(session, all)
}
export const isReading = (session: string) => reading.has(session)
/** Wait until the draft of a session has all its files. */
export const whenRead = async (session: string) => {
  while (reading.has(session)) {
    await reading.get(session)
  }
}

/** What was written and attached in a session, and not sent yet. */
export const draftOf = (session: string) => ({
  text: sessionStorage.getItem(TEXT + session) ?? '',
  files: drafts.get(session) ?? [],
})
export const keepText = (session: string, text: string) => sessionStorage.setItem(TEXT + session, text)
export const keepFiles = (session: string, files: Attachment[]) => drafts.set(session, files)
/** Take it along to another session, where something can be written already. */
export const moveDraft = (from: string, to: string) => {
  const moving = whenRead(from).then(() => move(from, to))
  if (isReading(from)) {
    keepReading(to, moving) // that session can be opened before
  }
  return moving
}
const move = (from: string, to: string) => {
  const { text, files } = draftOf(from)
  if (text || files.length > 0) {
    const there = draftOf(to)
    keepText(to, [there.text, text].filter(Boolean).join('\n'))
    keepFiles(to, [...there.files, ...files])
    keepText(from, '')
    keepFiles(from, [])
  }
}
