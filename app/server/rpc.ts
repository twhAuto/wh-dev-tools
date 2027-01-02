// What the chats with Codex, Antigravity and Grok have in common: each speaks JSON-RPC in lines, asks the
// owner in requests of its own, and names a session only after it has started.
import type { Answer, Item } from '../shared/types.ts'
import { type Any, Chat } from './chat.ts'

export type Asked = { id: number | string; method: string; params: Any }
type Waiting = { resolve: (result: Any) => void; reject: (error: Error) => void }

/** What the owner sees of a question. */
export type Shown = Partial<Extract<Item, { request: string }>> & { tool: string }

/** Without what has no value. */
export const given = (all: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(all).filter(([, one]) => one != null))

export abstract class RpcChat extends Chat {
  /** What the program asked the owner, by the item that shows it. */
  protected readonly asked = new Map<string, Asked>()
  /** The steps that are not done. */
  protected readonly running = new Set<string>()
  protected isLost = false // the program could not open the session
  #requests = 0
  #calls = new Map<string, Any>() // what we asked the program, by the name of the request
  #waiting = new Map<string, Waiting>() // who waits for the answer to it
  #others = new Set<Asked['id']>() // what it asked that Agent Hub does not know

  /** What the program answered to a request. */
  protected abstract replied(method: string, params: Any, result: Any, error: Any): void
  /** What the program said by itself. */
  protected abstract heard(method: string, params: Any): void
  /** What was sent, apart from answers. */
  protected abstract asks(method: string, params: Any): void
  /** What the owner sees of a question, or null when Agent Hub does not know it. */
  protected abstract show(asked: Asked): Shown | null
  protected abstract resultOf(asked: Asked, answer: Answer): Any
  /** What the owner answered, from the result that told it to the program. */
  protected abstract answerOf(asked: Asked, result: Any): Answer

  protected get hasBackground() {
    return this.running.size > 0
  }

  /** Whether the program still has to answer such a request. */
  protected isAsking(method: string) {
    return [...this.#calls.values()].some(call => call.method === method)
  }

  /** A request to the program. */
  protected call(method: string, params: object) {
    return { jsonrpc: '2.0', id: `hub-${this.#requests}`, method, params }
  }

  /** Ask the program something, and wait for the answer. */
  protected request(method: string, params: object) {
    const message = this.call(method, params)
    const reply = new Promise<Any>((resolve, reject) => this.#waiting.set(message.id, { resolve, reject }))
    this.tell(message)
    return reply
  }

  async answer(id: string, answer: Answer) {
    const asked = this.asked.get(id)
    const item = this.all.get(id)
    if (!asked || !item?.isOpen) {
      return
    }
    this.tell({ jsonrpc: '2.0', id: asked.id, result: this.resultOf(asked, answer) })
    if (!answer.allow && answer.message && item.kind === 'ask') {
      await this.refused(asked)
      await this.send(answer.message) // a refusal has no words of its own, but a message comes right after it
    }
  }

  /** Wait until the program has heard a refusal, if it takes no message before that. */
  protected async refused(_asked: Asked) {}

  protected sent({ id, method, params, result }: Any) {
    if (method) {
      if (id !== undefined) {
        this.#requests++
        this.#calls.set(id, { method, params })
      }
      this.asks(method, params)
      return
    }
    this.#others.delete(id)
    const item = this.itemFor(id)
    if (item && result) {
      const answer = this.answerOf(this.asked.get(item)!, result)
      this.all.put({ ...this.all.get(item), isOpen: false, answer })
      this.emit('state')
    }
  }

  /** The item that shows a question of the program. */
  protected itemFor(request: Asked['id']) {
    return [...this.asked].find(([, { id }]) => id === request)?.[0]
  }

  protected forget(why: string) {
    this.#requests = 0
    this.isLost = false
    this.#calls.clear()
    this.asked.clear()
    this.#others.clear()
    this.running.clear()
    const waiting = [...this.#waiting.values()]
    this.#waiting.clear()
    waiting.forEach(({ reject }) => reject(new Error(why)))
  }

  protected line({ id, method, params, result, error }: Any) {
    if (method && id !== undefined) {
      return this.#question({ id, method, params })
    }
    if (method) {
      return this.heard(method, params)
    }
    const call = this.#calls.get(id)
    this.#calls.delete(id)
    if (call) {
      this.replied(call.method, call.params, result, error)
    }
    const waiting = this.#waiting.get(id)
    this.#waiting.delete(id)
    error ? waiting?.reject(new Error(error.message)) : waiting?.resolve(result)
  }

  #question(asked: Asked) {
    const shown = this.show(asked)
    if (!shown) {
      this.#others.add(asked.id)
      this.answerOthers()
      return
    }
    const { itemId, turnId, toolCall } = asked.params
    const item = `ask-${itemId ?? toolCall?.toolCallId ?? turnId}-${asked.id}` // each program counts from zero
    this.asked.set(item, asked)
    this.all.put({ id: item, kind: 'ask', request: String(asked.id), always: [], isOpen: true, ...shown })
    this.emit('state')
  }

  protected answerOthers() {
    if (this.program?.isReplaying) {
      return
    }
    for (const id of [...this.#others]) {
      this.tell({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Agent Hub does not know this request' } })
    }
  }
}
