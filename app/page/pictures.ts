// Pictures that the owner adds to a message.

const READABLE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] // by Claude
const EDGE = 2000 // pixels; Claude makes larger ones smaller, and refuses them when a session has many
const LARGE = 3 * 1024 * 1024

const toAddress = (picture: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(picture)
  })

/** The picture as an address that holds all of it, in a size and kind that Claude can read. */
export const readPicture = async (file: File) => {
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error(`${file.name} is not a picture that can be read here.`)
  })
  const { width, height } = picture
  const scale = Math.min(1, EDGE / Math.max(width, height))
  if (scale === 1 && file.size <= LARGE && READABLE.includes(file.type)) {
    return toAddress(file)
  }
  const canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale))
  canvas.getContext('2d')?.drawImage(picture, 0, 0, canvas.width, canvas.height)
  return toAddress(await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 }))
}

/** The pictures among what was copied. Text that an office program copies has a picture of itself beside it. */
export const copied = (data: DataTransfer) =>
  data.getData('text/plain') ? [] : [...data.files].filter(({ type }) => type.startsWith('image/'))
