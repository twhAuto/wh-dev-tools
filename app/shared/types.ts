// What the program and its page tell each other.

export type Mode = 'manual' | 'acceptEdits' | 'plan' | 'auto'
export type Is = 'idle' | 'working' | 'background' | 'waiting'
/** `effort` says how long it thinks if nobody chose that, when its agent has to be told. */
export type Model = { value: string; name: string; about: string; effort?: string }

/** What an approval for the whole chat covers, as Claude Code suggests it. */
export type Rule = {
  type: string
  mode?: string
  directories?: string[]
  rules?: { toolName: string; ruleContent?: string }[]
}
export type Answer = { allow: boolean; always?: boolean; message?: string; answers?: Record<string, string> }
export type Input = Record<string, unknown>
export type Question = {
  question: string
  multiSelect?: boolean
  options: { label: string; description?: string }[]
}

type Asked = {
  id: string
  request: string
  tool: string
  about: string
  reason?: string
  input: Input
  always: Rule[]
  isOpen: boolean
  answer?: Answer
}
export type Item =
  /** Each picture is an address that holds all of it, or the name of a file, for which the page asks. */
  | { id: string; kind: 'you'; text: string; pictures?: string[] }
  | { id: string; kind: 'text'; text: string; isLive?: boolean; message?: string }
  | { id: string; kind: 'note'; text: string; isError?: boolean }
  | {
      id: string
      kind: 'tool'
      tool: string
      about: string
      input: Input
      state: 'running' | 'done' | 'failed' | 'stopped'
      result?: string
      /** The names of the files. */
      pictures?: string[]
    }
  | ({ kind: 'ask' | 'plan' | 'question' } & Asked)

/** What is shown in the middle: a chat, or a worker or sub-agent, which takes no messages. */
export type ChatState = {
  kind: 'chat'
  /** Who answers in it. */
  agent: Agent
  /** Where the session was started, like in the list. */
  from: From | null
  /** Who answered in the earlier session that this one of Agent Hub goes on with, or null. */
  goesOn: Agent | null
  /** Whether it starts as a copy of that one. Otherwise its agent reads first what was said there. */
  isCopy: boolean
  /** Whether nothing was sent to it from here yet. */
  isUntouched: boolean
  is: Is
  name: string | null
  folder: string
  mode: Mode
  model: string | null
  models: Model[]
}
export type WorkerState = {
  kind: 'worker' | 'helper'
  is: 'idle' | 'working'
  name: string
  agent: Agent
  about: string
}
export type ShownState = ChatState | WorkerState

/** The folder of a session: its notes, and its other files with their sizes. */
export type Files = { folder: string; notes: string; files: { name: string; size: number }[] }

/** What is directly in a folder of a project, or not all when it has very many entries. */
export type Folder = { entries: { name: string; isFolder: boolean }[]; isAll: boolean }
/**
 * What is at a place in a project: a folder, a text, a picture as an address that holds all of it, or why a
 * file cannot be shown. Only the version comes when the page knows that one already.
 */
export type Place = { version: string } & Partial<Folder & { text: string; address: string; problem: string }>

export type Agent = 'claude' | 'codex' | 'antigravity' | 'grok'
/** What the app asks beside the agents, each with a command of its own. */
export type Service = 'github' | 'notion'
/** The programs whose own sessions are in the list. */
export type From = 'claude' | 'codex'
/** A session in the list. Agent Hub knows one that was opened here by `id`, and the others by `log`. */
export type Row = {
  id: string | null
  log: string | null
  /** Where the session was started, or null for Agent Hub. It stays the same when the session is used here. */
  from: From | null
  /** Who answers in it. */
  agent: Agent
  name: string | null
  folder: string
  last: number
  is: Is | null
  /** What the program in which it is open outside Agent Hub does with it, if anything. */
  elsewhere: 'working' | 'waiting' | null
  hasNews: boolean
  /** Its sub-agents, newest first. */
  helpers: Helper[]
}
/** An agent that a session or another sub-agent started by itself. */
export type Helper = {
  id: string
  /** The step of the chat that started it. */
  call: string
  /** The sub-agent that started it, or null for the session. */
  parent: string | null
  name: string
  state: 'working' | 'done' | 'stopped'
  about: string
}
export type Project = {
  name: string
  folder: string
  /** The project that the owner added and in which this repository is, or null when they added this one. */
  root: string | null
  /** When a session was last used in it, or 0. */
  last: number
  sessions: Row[]
  /** Why not all that is in it may be shown. */
  problem: string | null
}
export type Part = { name: string; agent: Agent; state: string; about: string; reason: string }
export type Run = {
  name: string
  title: string
  /** The session that started it, or null when it was not one of Agent Hub. */
  session: string | null
  state: string
  reason: string
  isRunning: boolean
  parts: Part[]
}

export type Tool = {
  id: Agent | Service
  name: string
  version: string | null
  newest: string | null
  isSignedIn: boolean | null
  /** What its button does, and the command behind it. */
  next: { does: 'install' | 'sign in' | 'update'; command: string } | null
  isBusy: boolean
  said: { text: string; isError: boolean } | null
}
export type Usage = {
  agent: string
  limit: string
  used: number
  resets: number
  /** Percent of the limit in a day or an hour, and how much is used when the limit starts again. */
  pace: { used: number; per: 'day' | 'hour'; atReset: number } | null
}

export type HubState = {
  assistant: Row | null
  projects: Project[] | null
  /** The sessions that are in none of the projects. */
  others: Row[]
  /** Folders with such sessions, which the owner may want to add. */
  suggested: string[]
  /** Why the earlier sessions are missing. */
  problem: string | null
  runs: Run[]
  tools: Tool[]
  usage: Usage[]
  /** The models that each agent offers, once it has named them. */
  models: Partial<Record<Agent, Model[]>>
}

/** What a project cannot show before the owner has set up a service. */
export type Needs = { needs: Service }
/** An open pull request. */
export type Pull = {
  number: number
  title: string
  address: string
  author: string
  from: string
  into: string
  last: number
  isDraft: boolean
  hasConflicts: boolean
  checks: 'passed' | 'failed' | 'running' | null
}
/** One of the lists on the page of a project. The problem is why it cannot be read now. */
export type Listed<T> = { id: string; open: T[]; isAll: boolean; problem: string | null }
/** The open pull requests of one repository, which has its owner/name as ID. */
export type PullList = Listed<Pull>
/** Those of the project itself and of the repositories in it, as far as they are on GitHub. */
export type Pulls = { lists: PullList[] }

/** Where a ticket system keeps the tickets of a project. */
export type Backlog = { system: 'notion'; id: string; name: string }
export type Ticket = {
  id: string | null
  name: string
  address: string
  status: string | null
  priority: string | null
}
/** `isLater` is for a status such as Backlog, which nobody works on yet. */
export type TicketGroup = { status: string | null; isLater: boolean; tickets: Ticket[] }
/** What is open in one backlog, and the repositories in the project that have their tickets there. */
export type TicketList = Listed<TicketGroup> & { name: string; repositories: string[] }
/** `backlog` is that of the project itself. Each list is there once, also when several repositories share it. */
export type Tickets = { backlog: Backlog | null; lists: TicketList[] }

/** The lines of the event stream. */
export type Event =
  | { type: 'hub'; hub: HubState }
  | { type: 'all'; items: Item[]; state: ShownState; files: Files | null }
  | { type: 'items'; items: Item[] }
  | { type: 'state'; state: ShownState }
  | { type: 'files'; files: Files }
  | { type: 'gone'; instead?: string } // the session that took its place, if one did
  | { type: 'alive' }

/** What has to be asked before a message is sent. */
export type Ask = { ask: 'trust'; folder: string } | { ask: 'elsewhere' }
