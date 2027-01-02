// The projects: the folders that the owner added, and the repositories in each.
import fs from 'node:fs/promises'
import path from 'node:path'

import { isInside } from '../../extension/lib/hub.js'

const DEPTH = 5
const MOST = 5000 // folders to look at for one project, so that a whole disk does not keep the computer busy
const WITHOUT = new Set(['node_modules', 'venv', '__pycache__', 'target', 'dist', 'build']) // never the owner's own
const WORKTREE = /^gitdir: .+\/\.git\/worktrees\//

/** What is in the folder of a project, and why that may not be all. */
export type Search = { repositories: string[]; problem: string | null }

/** Whether a folder is a repository or the worktree of one. An empty `.git` folder makes none. */
const gitIn = async (folder: string) => {
  const git = path.join(folder, '.git')
  const found = await fs.stat(git).catch(() => null) // it can be a link, which Git follows too
  if (found?.isFile()) {
    return WORKTREE.test(await fs.readFile(git, 'utf8').catch(() => '')) ? 'worktree' : 'repository' // with data elsewhere
  }
  return found?.isDirectory() && (await fs.stat(path.join(git, 'HEAD')).catch(() => null)) ? 'repository' : null
}

/** Find the repositories in a folder, unless it is one itself. What is inside a repository belongs to it. */
export const search = async (root: string, most = MOST): Promise<Search> => {
  const repositories: string[] = []
  let level = [root]
  let looked = 0
  for (let depth = 0; depth <= DEPTH; depth++) {
    const next: string[] = []
    for (const folder of level) {
      if (++looked > most) {
        return { repositories, problem: 'It holds too many folders to look at all of them.' }
      }
      const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => null)
      if (!entries) {
        if (folder === root) {
          return { repositories, problem: 'This folder is gone, or cannot be read.' }
        }
        continue
      }
      const git = entries.some(({ name }) => name === '.git') ? await gitIn(folder) : null
      if (git) {
        if (git === 'repository' && folder !== root) {
          repositories.push(folder)
        }
        continue
      }
      // A link is no folder here, so none is followed.
      const inside = entries.filter(one => one.isDirectory() && !one.name.startsWith('.') && !WITHOUT.has(one.name))
      next.push(...inside.map(({ name }) => path.join(folder, name)))
    }
    level = next
  }
  return { repositories, problem: null }
}

const innermost = (folder: string, projects: string[]) =>
  projects
    .filter(one => isInside(folder, [one]))
    .reduce<string | null>((a, b) => (a && a.length > b.length ? a : b), null)

/** The project that a session belongs to, or null. That of a worktree belongs to its repository. */
export const projectOf = (folder: string, repository: string, projects: string[]) => {
  const own = innermost(folder, projects)
  return own && isInside(own, [repository]) ? own : (innermost(repository, projects) ?? own)
}

/** The folders that are in none of the others. */
export const outermost = (folders: string[]) =>
  folders.filter(one => !folders.some(other => other !== one && isInside(one, [other])))
