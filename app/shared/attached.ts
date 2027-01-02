// Files that come with a message. They are saved in the folder of the session, and the message names them in
// its last lines. So every agent can read them, and every log says which they were.
const TITLE = 'Attached files:'

export const withFiles = (text: string, files: string[]) =>
  files.length > 0 ? [...(text ? [text, ''] : []), TITLE, ...files.map(file => `- ${file}`)].join('\n') : text

/** The words of a message, and the files that came with it. */
export const apart = (message: string) => {
  const at = message.lastIndexOf(TITLE)
  const files = at < 0 ? [] : message.slice(at + TITLE.length + 1).split('\n')
  return files.length > 0 && files.every(file => file.startsWith('- /'))
    ? { text: message.slice(0, at).trimEnd(), files: files.map(file => file.slice(2)) }
    : { text: message, files: [] }
}
