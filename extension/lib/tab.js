'use strict'
// A tab with the page of a chat in it, and what its links open.
const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const vscode = require('vscode')

const FLUSH = 50 // milliseconds between updates of the page while an answer streams in

const page = (webview, media) => {
  const nonce = crypto.randomBytes(16).toString('hex')
  const at = name => webview.asWebviewUri(vscode.Uri.joinPath(media, name))
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="${at('view.css')}">
<title>Agent Hub</title>
</head>
<body>
<script nonce="${nonce}" src="${at('markdown.js')}"></script>
<script nonce="${nonce}" src="${at('view.js')}"></script>
</body>
</html>`
}

/** Open a link of an answer: a web page in the browser, or a file in the editor. It can be in any of the folders. */
const openLink = async (href, folders) => {
  if (/^https?:\/\//i.test(href)) {
    await vscode.env.openExternal(vscode.Uri.parse(href, true))
    return
  }
  const [, name, line] = /^(?:file:\/\/)?(.*?)(?:(?:#L|:)(\d+).*)?$/.exec(decodeURI(href))
  const files = folders.map(folder => path.resolve(folder, name.replace(/^~(?=\/)/, os.homedir())))
  const isThere = await Promise.all(files.map(file => fs.stat(file).then(found => found.isFile(), () => false)))
  const file = files[isThere.indexOf(true)]
  if (!file) {
    throw new Error(`There is no file ${files[0]}.`)
  }
  const start = new vscode.Position(Math.max(0, Number(line ?? 1) - 1), 0)
  await vscode.window.showTextDocument(vscode.Uri.file(file), {
    selection: new vscode.Range(start, start), viewColumn: vscode.ViewColumn.Beside,
  })
}

/**
 * What a tab shows can go on while the tab is closed. Each kind says what that is: `title`, `folders`
 * for its links, `list()` with the items, `state()`, `saved()` for after a restart, and `closed()`.
 */
class Tab {
  panel = null
  #changed = new Map()
  #timer

  constructor(extensionUri) {
    this.extensionUri = extensionUri
  }

  /** Show a new or changed item soon, together with others. */
  put(item) {
    this.#changed.set(item.id, item)
    this.#timer ??= setTimeout(() => this.#flush(), FLUSH)
  }

  #flush() {
    clearTimeout(this.#timer)
    this.#timer = undefined
    const items = [...this.#changed.values()]
    this.#changed.clear()
    this.panel?.webview.postMessage({ type: 'items', items })
  }

  /** Show the state, and before it the items that led to it. */
  update() {
    this.#flush()
    this.panel?.webview.postMessage({ type: 'state', state: this.state(), saved: this.saved() })
    if (this.panel) {
      this.panel.title = this.title
    }
  }

  show(panel) {
    if (this.panel) {
      this.panel.reveal()
      return
    }
    this.panel = panel ?? vscode.window.createWebviewPanel('agentHub.chat', this.title, vscode.ViewColumn.Active)
    const { webview } = this.panel
    const media = vscode.Uri.joinPath(this.extensionUri, 'media')
    webview.options = { enableScripts: true, localResourceRoots: [media] }
    this.panel.iconPath = vscode.Uri.joinPath(media, 'icon.svg')
    webview.onDidReceiveMessage(message => this.received(message))
    webview.html = page(webview, media)
    this.panel.onDidDispose(() => {
      this.panel = null
      this.closed()
    })
  }

  received(message) {
    if (message.type === 'ready') {
      this.#changed.clear()
      this.panel?.webview.postMessage({ type: 'all', items: this.list(), state: this.state(), saved: this.saved() })
    }
    if (message.type === 'link') {
      openLink(message.href, this.folders).catch(error => vscode.window.showWarningMessage(error.message))
    }
  }
}

module.exports = { Tab }
