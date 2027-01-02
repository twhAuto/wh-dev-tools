// What is open in a project: its pull requests on GitHub and its tickets in Notion.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { repositoryOf } from '../server/github.ts'
import { Hub } from '../server/hub.ts'
import { commandOf, inTurn } from '../server/services.ts'
import type { Backlog, Pulls, Tickets } from '../shared/types.ts'
import { makeHome, removeHome } from './world.ts'

let home: string
let project: string
let hub: Hub

const inHome = (name: string) => path.join(home, name)
const write = (name: string, value: unknown) => {
  fs.mkdirSync(path.dirname(inHome(name)), { recursive: true })
  fs.writeFileSync(inHome(name), typeof value === 'string' ? value : JSON.stringify(value))
}
const asked = () => fs.readFileSync(inHome('asked'), 'utf8').trim().split('\n')
const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { stdio: 'pipe' })
const isAt = (address: string, folder = project) => {
  fs.mkdirSync(folder, { recursive: true })
  git('init', '-q', folder)
  execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', address])
}

beforeEach(async () => {
  ;({ home, project } = makeHome())
  const sessions = [{ agent: 'claude', id: 'x', name: 'Old', folder: project, log: '', last: 1, in_use: false }]
  write('projects.json', { projects: [{ name: 'tea', folder: project, last: 1, sessions }] })
  hub = new Hub()
  await hub.readProjects()
  await hub.addProject(project)
})
afterEach(() => {
  hub.end()
  removeHome(home)
})

const pull = (number: number, more: object) => ({
  ...{ number, title: `AH-${number}: Tea`, url: `https://github.com/me/tea/pull/${number}`, isDraft: false },
  ...{ author: { login: 'me' }, headRefName: 'feat/tea', baseRefName: 'main', updatedAt: '2027-01-02T00:00:00Z' },
  ...{ mergeable: 'MERGEABLE', statusCheckRollup: [], ...more },
})
const run = (name: string, conclusion: string, startedAt = '') => ({
  ...{ __typename: 'CheckRun', name, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, startedAt },
})

test('the repository is found in every form of its address', async () => {
  git('init', '-q')
  assert.equal(await repositoryOf(project), null)
  git('remote', 'add', 'origin', 'x')
  const addresses = {
    'https://github.com/me/tea.git': 'me/tea',
    'https://github.com/me/tea.pot/': 'me/tea.pot',
    'https://token@github.com/me/tea': 'me/tea',
    'git@github.com:me/tea.git': 'me/tea',
    'ssh://git@github.com/me/tea.git': 'me/tea',
    'https://notgithub.com/me/tea.git': null,
    'https://example.com/github.com/tea': null,
    '/home/me/tea.git': null,
  }
  for (const [address, repository] of Object.entries(addresses)) {
    git('remote', 'set-url', 'origin', address)
    assert.equal(await repositoryOf(project), repository, address)
  }
})

test('pull requests that are ready come first, each with its checks', async () => {
  isAt('git@github.com:me/tea.git')
  write('github.json', [
    pull(1, { isDraft: true, statusCheckRollup: [run('a', 'SUCCESS'), { context: 'b', state: 'PENDING' }] }),
    pull(2, { statusCheckRollup: [run('a', 'SUCCESS'), { context: 'b', state: 'FAILURE' }], author: null }),
    pull(3, { updatedAt: '2027-01-03T00:00:00Z', mergeable: 'CONFLICTING' }),
    // A check that ran again counts only the last time.
    pull(4, { isDraft: true, statusCheckRollup: [run('a', 'SUCCESS', '2'), run('a', 'FAILURE', '1')] }),
    pull(5, { isDraft: true, statusCheckRollup: [run('a', ''), run('b', 'SKIPPED')] }),
    // Three that only share the name.
    pull(6, {
      isDraft: true,
      statusCheckRollup: [
        { ...run('a', 'FAILURE', '1'), workflowName: 'Build' },
        { ...run('a', 'SUCCESS', '2'), workflowName: 'Docs' },
        { context: 'a', state: 'SUCCESS', startedAt: '3' },
      ],
    }),
  ])
  const [{ id, open, isAll, problem }] = ((await hub.pulls(project)) as Pulls).lists
  assert.deepEqual([id, isAll, problem], ['me/tea', true, null])
  assert.deepEqual(
    open.map(({ number, checks, hasConflicts }) => [number, checks, hasConflicts]),
    [
      [3, null, true],
      [2, 'failed', false],
      [1, 'running', false],
      [4, 'passed', false],
      [5, 'running', false],
      [6, 'failed', false],
    ],
  )
  assert.match(asked()[0], /^gh pr list --repo github\.com\/me\/tea --state open /)
})

test('a project that is not on GitHub has no pull requests, and GitHub is not asked', async () => {
  assert.deepEqual(await hub.pulls(project), { lists: [] })
  assert.ok(!fs.existsSync(inHome('asked')))
})

test('without a sign-in, GitHub is to be set up; another problem is said in its words', async () => {
  isAt('https://github.com/me/tea')
  write('github-error', 'To get started with GitHub CLI, please run:  gh auth login')
  assert.deepEqual(await hub.pulls(project), { needs: 'github' })
  write('github-error', 'HTTP 401: Bad credentials')
  assert.deepEqual(await hub.pulls(project), { needs: 'github' })
  write('github-error', 'Could not resolve to a Repository\n')
  const problem = 'Your GitHub sign-in cannot see this. It may be private, renamed or deleted.'
  assert.deepEqual(await hub.pulls(project), { lists: [{ id: 'me/tea', open: [], isAll: true, problem }] })
  write('github-error', 'error connecting to api.github.com\n')
  assert.equal(((await hub.pulls(project)) as Pulls).lists[0].problem, 'error connecting to api.github.com')
})

test('the pull requests are those that the owner sees, also when agents sign in as somebody else', async () => {
  isAt('https://github.com/me/tea')
  write('github.json', [pull(1, {})])
  write('bin/gh', `#!/bin/sh\necho "bot $*" >>"$HOME/asked"\nexec cat "$HOME/none.json" "$@"\n`)
  fs.chmodSync(inHome('bin/gh'), 0o700)
  const { PATH } = process.env
  process.env.PATH = `${inHome('bin')}:${PATH}`
  try {
    const [{ open, problem }] = ((await hub.pulls(project)) as Pulls).lists
    assert.deepEqual([open.length, problem], [1, null])
    assert.ok(asked().every(one => one.startsWith('gh ')))
    process.env.PATH = `${inHome('bin')}:${inHome('links')}`
    fs.mkdirSync(inHome('links'))
    assert.equal(commandOf('github'), inHome('bin/gh')) // better than none
  } finally {
    process.env.PATH = PATH
  }
})

test('a project also has the pull requests of the repositories in it, each repository once', async () => {
  const at = (...names: string[]) => path.join(project, ...names)
  isAt('git@github.com:me/milk.git', at('milk'))
  isAt('https://github.com/me/milk', at('old/milk')) // a second clone
  isAt('git@github.com:me/cup.git', at('cup'))
  isAt('git@github.com:me/lid.git', at('lid'))
  isAt('/only/here', at('notes'))
  await hub.readProjects(true)
  write('github/me_milk.json', [pull(1, {}), pull(2, { updatedAt: '2027-01-03T00:00:00Z' })])
  write('github/me_cup.json', [pull(3, { updatedAt: '2027-01-04T00:00:00Z' })])
  const shown = async (name: string) =>
    ((await hub.pulls(name)) as Pulls).lists.map(one => [one.id, one.problem, ...one.open.map(({ number }) => number)])
  const all = [
    ['me/cup', null, 3],
    ['me/milk', null, 2, 1],
    ['me/lid', 'Your GitHub sign-in cannot see this. It may be private, renamed or deleted.'], // and hides none of the others
  ]
  assert.deepEqual(await shown(project), all)
  assert.equal(asked().length, 3)
  assert.deepEqual(await shown(at('milk')), [all[1]]) // the page of a repository has only its own
})

test('only a few commands run at the same time, and one that fails makes room for the next', async () => {
  let [atWork, most] = [0, 0]
  const work = (place: number) =>
    inTurn(async () => {
      most = Math.max(most, ++atWork)
      await new Promise(resolve => setTimeout(resolve, 5))
      atWork--
      if (place % 3 === 0) {
        throw new Error('no')
      }
      return place
    })
  for (const _ of [1, 2]) {
    const all = await Promise.allSettled(Array.from({ length: 11 }, (_, place) => work(place)))
    assert.deepEqual([most, all.filter(({ status }) => status === 'fulfilled').length], [4, 7])
  }
})

test('only a project in the list is looked at', async () => {
  assert.throws(() => hub.pulls(home), /no longer in the list/)
  await assert.rejects(hub.tickets(home), /no longer in the list/)
  assert.throws(() => hub.setBacklog(home, null), /no longer in the list/)
})

const text = (words: string) => [{ plain_text: words }]
const option = (name: string) => ({ id: `id of ${name}`, name })
const URGENCY = { type: 'select', select: { options: ['High', 'Middle', 'Low'].map(option) } }
const ticket = (number: number, status: string | null, priority: string | null, kind = 'select') => ({
  url: `https://notion/${number}`,
  properties: {
    Priority: { type: 'select', select: priority && option(priority) },
    Size: { type: 'select', select: option('S') },
    Status: { type: kind, [kind]: status && option(status) },
    'Issue ID': { type: 'unique_id', unique_id: { prefix: 'T', number } },
    Task: { type: 'title', title: [...text('Make '), ...text(`tea ${number}`)] },
  },
})
const inNotion = (status: object, results: object[], hasMore = false) => {
  const found = [
    { id: 'pot', title: text('Tea tickets') },
    { id: 'cup', title: [] },
    { id: 'old', title: text('Old'), in_trash: true },
  ]
  write('notion/v1_search.json', { results: found })
  write('notion/v1_data_sources_pot.json', { properties: { Priority: URGENCY, Status: status } })
  write('notion/v1_data_sources_pot_query.json', { results, has_more: hasMore })
}
/** Choose where the tickets are, and read them. */
const pick = async (id: string | null, from = hub) => {
  from.setBacklog(project, id)
  const { backlog, lists } = (await from.tickets(project)) as Tickets
  return { backlog, ...lists[0] }
}
const shown = ({ open }: Pick<Tickets['lists'][number], 'open'>) =>
  open.map(one => [one.status, one.isLater, ...one.tickets.map(({ id }) => id)])

test('the owner picks where the tickets of a project are, and that is kept', async () => {
  const none = { backlog: null, lists: [] }
  assert.deepEqual(await hub.tickets(project), none)
  assert.deepEqual(await hub.backlogs(), { needs: 'notion' })
  const options = ['Backlog', 'To Do', 'In Progress', 'Blocked', 'Done', "Won't Do"].map(option)
  inNotion({ type: 'select', select: { options } }, [
    ticket(1, 'Backlog', 'High'),
    ticket(2, 'In Progress', null),
    ticket(3, 'In Progress', 'Low'),
    ticket(8, 'In Progress', 'Middle'),
    ticket(4, 'Strange', 'High'),
    ticket(5, null, 'High'),
    ticket(6, 'In Progress', 'High'),
    ticket(7, 'To Do', 'High'),
  ])
  const backlog = { system: 'notion' as const, id: 'pot', name: 'Tea tickets' }
  assert.deepEqual(await hub.backlogs(), { backlogs: [backlog, { ...backlog, id: 'cup', name: 'Without a name' }] })
  const said = await pick('pot')
  assert.deepEqual([said.backlog, said.isAll], [backlog, true])
  assert.deepEqual(shown(said), [
    ['In Progress', false, 'T-6', 'T-8', 'T-3', 'T-2'], // the most urgent first
    ['To Do', false, 'T-7'],
    ['Strange', false, 'T-4'],
    [null, false, 'T-5'],
    ['Backlog', true, 'T-1'],
  ])
  assert.deepEqual(said.open[0].tickets[0], {
    ...{ id: 'T-6', name: 'Make tea 6', address: 'https://notion/6', status: 'In Progress', priority: 'High' },
  })
  const { filter } = JSON.parse(asked().at(-1)!.replace(/^\S+ /, ''))
  assert.deepEqual(filter, {
    and: ['Done', "Won't Do"].map(name => ({ property: 'Status', select: { does_not_equal: name } })),
  })

  const next = new Hub()
  await next.readProjects()
  assert.deepEqual(((await next.tickets(project)) as Tickets).backlog, backlog)
  assert.throws(() => next.setBacklog(project, 'kettle'), /is gone/)
  next.setBacklog(project, null)
  assert.deepEqual(await next.tickets(project), none)
  next.end()
})

test('a status of Notion says itself what is complete', async () => {
  const options = ['Not started', 'In progress', 'Drunk'].map(option)
  const groups = [
    { name: 'To-do', option_ids: ['id of Not started'] },
    { name: 'Complete', option_ids: ['id of Drunk'] },
  ]
  const tickets = [ticket(1, 'Not started', 'High', 'status'), ticket(2, 'In progress', 'Low', 'status')]
  inNotion({ type: 'status', status: { options, groups } }, tickets, true)
  await hub.backlogs()
  const said = await pick('pot')
  const both = [
    ['In progress', false, 'T-2'],
    ['Not started', false, 'T-1'],
  ]
  assert.deepEqual([shown(said), said.isAll], [both, false])
  assert.match(asked().at(-1)!, /"filter":\{"and":\[\{"property":"Status","status":\{"does_not_equal":"Drunk"\}\}\]\}/)
})

test('tickets without any status are shown as well', async () => {
  const { Task } = ticket(1, null, null).properties
  inNotion({ type: 'rich_text' }, [{ url: 'https://notion/1', properties: { Task } }])
  await hub.backlogs()
  assert.deepEqual(shown(await pick('pot')), [[null, false, null]])
  assert.doesNotMatch(asked().at(-1)!, /filter/)
})

test('when Notion no longer knows the owner, it is to be set up again, and the button follows', async () => {
  inNotion({ type: 'select', select: { options: [] } }, [])
  await hub.backlogs()
  hub.setBacklog(project, 'pot')
  fs.renameSync(inHome('notion'), inHome('notion-before'))
  assert.deepEqual(await hub.tickets(project), { needs: 'notion' })
  fs.renameSync(inHome('notion-before'), inHome('notion'))
  fs.rmSync(inHome('notion/v1_data_sources_pot.json'))
  const [{ open, problem }] = ((await hub.tickets(project)) as Tickets).lists
  assert.deepEqual(open, [])
  assert.match(problem ?? '', /404 Not Found/)
})

test('a project also has the tickets of the repositories in it, and a list that they share once', async () => {
  const places = ['cup', 'lid', 'milk', 'notes', 'old'].map(name => path.join(project, name))
  places.forEach(folder => isAt('/only/here', folder))
  await hub.readProjects(true)
  const status = { type: 'select', select: { options: ['To Do'].map(option) } }
  inNotion(status, [ticket(1, 'To Do', 'High')])
  write('notion/v1_data_sources_cup.json', { properties: { Priority: URGENCY, Status: status } })
  write('notion/v1_data_sources_cup_query.json', { results: [ticket(2, 'To Do', 'Low')], has_more: false })
  write('notion/v1_search.json', {
    results: [
      ...[
        { id: 'pot', title: text('Tea') },
        { id: 'cup', title: text('Cups') },
        { id: 'gone', title: text('Bags') },
      ],
    ],
  })
  await hub.backlogs()
  const [cup, lid, milk, , old] = places
  const choices: [string, string][] = [
    [milk, 'cup'],
    [cup, 'cup'],
    [lid, 'pot'],
    [old, 'gone'],
  ]
  choices.forEach(([folder, id]) => hub.setBacklog(folder, id))
  const look = async (folder: string) => {
    const { backlog, lists } = (await hub.tickets(folder)) as Tickets
    const about = lists.map(one => [one.name, one.repositories.join(), one.problem !== null, ...shown(one).flat()])
    return [(backlog as Backlog | null)?.name ?? null, ...about]
  }
  const bags = ['Bags', 'old', true] // which hides none of the others
  const cups = ['Cups', 'cup,milk', false, 'To Do', false, 'T-2']
  const tea = ['Tea', 'lid', false, 'To Do', false, 'T-1']
  assert.deepEqual(await look(project), [null, bags, cups, tea])
  hub.setBacklog(project, 'pot') // its own comes first
  assert.deepEqual(await look(project), ['Tea', tea, bags, cups])
  assert.deepEqual(await look(cup), ['Cups', ['Cups', '', ...cups.slice(2)]])
})

test('all databases can be picked, also when Notion names them in several steps', async () => {
  inNotion({ type: 'rich_text' }, [])
  const some = (from: number, count: number) =>
    Array.from({ length: count }, (_, n) => ({ id: `list-${from + n}`, title: text(`List ${from + n}`) }))
  write('notion/v1_search.json', { results: some(0, 100), has_more: true, next_cursor: 'more' })
  write('notion/v1_search-more.json', { results: some(100, 3), has_more: false, next_cursor: null })
  const said = await hub.backlogs()
  assert.equal('backlogs' in said && said.backlogs.length, 103)
  assert.match(asked().at(-1)!, /"start_cursor":"more"/)
})
