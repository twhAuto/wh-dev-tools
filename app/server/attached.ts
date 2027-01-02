// The files of the owner that come with one message, in the folder of its session.
import fs from 'node:fs'
import path from 'node:path'

/**
 * The agent can write in this folder, and could put a link to another place where it was. So it is held
 * open, and files are only saved and removed in the one that was checked.
 */
export class Attached {
  readonly #folder: string
  readonly #open: number
  readonly #names: string[] = []

  constructor(home: string) {
    this.#folder = path.join(home, 'files/attached')
    fs.mkdirSync(this.#folder, { recursive: true, mode: 0o700 })
    this.#open = fs.openSync(this.#folder, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY)
    if (fs.readlinkSync(this.#inside()) !== path.join(fs.realpathSync(home), 'files/attached')) {
      this.close()
      throw new Error(`${this.#folder} leads to another place, so no file can be attached here.`)
    }
  }

  /** A way to the folder that stays the same whatever has its name by then. */
  #inside(name = '') {
    return path.join(`/proc/self/fd/${this.#open}`, name)
  }

  /** Save a file, and return where it is. It never takes the place of another one. */
  save({ name, data }: { name: string; data: string }) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: a name with a line break could look like two files
    const plain = path.basename(name.replaceAll('\\', '/')).replace(/[\x00-\x1f]/g, '')
    const { name: stem, ext } = path.parse(/^\.{0,2}$/.test(plain) ? 'file' : plain)
    for (let number = 1; ; number++) {
      const own = `${stem.slice(0, 100)}${number > 1 ? `-${number}` : ''}${ext.slice(0, 20)}`
      try {
        fs.writeFileSync(this.#inside(own), data, { encoding: 'base64', mode: 0o600, flag: 'wx' })
        this.#names.push(own)
        return path.join(this.#folder, own)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error
        }
      }
    }
  }

  /** Remove what was saved for this message. */
  remove() {
    this.#names.forEach(name => fs.rmSync(this.#inside(name), { force: true }))
  }

  close() {
    fs.closeSync(this.#open)
  }
}
