'use strict'
// The page of one chat. It shows what the extension sends and hands back what the person does. Text
// from outside only ever becomes text: no HTML is made from it.
;(() => {
  const vscode = acquireVsCodeApi()
  const MODES = { manual: 'Ask every time', acceptEdits: 'Edit without asking', plan: 'Plan first', auto: 'Ask when risky' }
  const STATES = { idle: '', working: 'Working…', background: 'A command is still running', waiting: 'Needs your answer' }

  const make = (tag, fields = {}, ...children) => {
    const element = document.createElement(tag)
    for (const [name, value] of Object.entries(fields)) {
      if (name.startsWith('on')) {
        element.addEventListener(name.slice(2), value)
      } else if (name in element) {
        element[name] = value
      } else {
        element.setAttribute(name, value)
      }
    }
    element.append(...children.filter(child => child !== null && child !== undefined && child !== false))
    return element
  }
  const button = (label, onclick, className = '') => make('button', { type: 'button', className, onclick }, label)
  const post = (type, fields) => vscode.postMessage({ type, ...fields })

  const element = node => {
    if (typeof node === 'string') {
      return node
    }
    const made = make(node.tag, {}, ...node.children.map(element))
    if (node.tag === 'a') {
      made.href = '#'
      made.title = node.href
      made.addEventListener('click', event => {
        event.preventDefault()
        post('link', { href: node.href })
      })
    }
    if (node.start > 1) {
      made.start = node.start
    }
    return made
  }
  const markdown = text => make('div', { className: 'markdown' }, ...parseMarkdown(text).map(element))

  // What a tool is about to do, in full, so that nobody approves something unseen.
  const lines = (sign, text) => String(text).split('\n').map(line => make('div', { className: sign === '+' ? 'added' : 'removed' }, `${sign} ${line}`))
  const change = ({ old_string: before = '', new_string: after = '', replace_all: isAll }) =>
    make('pre', {}, isAll && make('div', {}, 'Everywhere in the file:'), ...lines('-', before), ...lines('+', after))
  const detail = (tool, input = {}) => {
    const { command, file_path: file, content, edits, description, ...rest } = input
    if (command !== undefined) {
      const extra = Object.keys(rest).length ? `\n${JSON.stringify(rest, null, 2)}` : ''
      return [make('pre', {}, command + extra)]
    }
    if (file !== undefined && (edits || input.new_string !== undefined)) {
      return [make('p', { className: 'file' }, file), ...(edits ?? [input]).map(change)]
    }
    if (file !== undefined && content !== undefined) {
      return [make('p', { className: 'file' }, file), make('pre', {}, ...lines('+', content))]
    }
    return [make('pre', {}, JSON.stringify(input, null, 2))]
  }

  /** What "Allow for this chat" covers. */
  const covers = always =>
    always.map(rule => rule.rules?.map(({ toolName, ruleContent }) => (ruleContent ? `${toolName}(${ruleContent})` : toolName)).join(', ')
      ?? (rule.mode ? `mode: ${MODES[rule.mode] ?? rule.mode}` : rule.directories ? `folder ${rule.directories.join(', ')}` : rule.type)).join('; ')

  const answered = ({ answer, tool, about }) => {
    const said = !answer ? 'No longer needed' : !answer.allow ? 'Not allowed' : answer.always ? 'Allowed for this chat' : 'Allowed'
    return make('p', { className: 'answered' }, `${said}: ${tool} ${about}${answer?.message ? ` (${answer.message})` : ''}`)
  }

  const reply = (id, answer) => post('answer', { id, answer })

  const drawAsk = item => {
    const isPlan = item.kind === 'plan'
    if (!item.isOpen && !isPlan) {
      return answered(item) // the line of the tool shows the details
    }
    const why = make('input', { type: 'text', placeholder: isPlan ? 'What should change?' : 'Say why, or what to do instead', 'aria-label': 'Reason' })
    const no = () => reply(item.id, { allow: false, message: why.value.trim() })
    why.addEventListener('keydown', event => event.key === 'Enter' && !event.isComposing && no())
    return make('section', { className: `card ${item.isOpen ? 'open' : ''}` },
      make('h4', {}, isPlan ? 'The plan' : `May I use ${item.tool}?`),
      !isPlan && item.about && item.about !== item.input.file_path && make('p', {}, item.about),
      item.reason && make('p', { className: 'hint' }, item.reason),
      ...(isPlan ? [markdown(item.input.plan ?? '')] : detail(item.tool, item.input)),
      item.isOpen
        ? make('div', { className: 'buttons' },
            button(isPlan ? 'Start' : 'Allow', () => reply(item.id, { allow: true }), 'primary'),
            !isPlan && item.always.length > 0 && make('button', { type: 'button', title: covers(item.always), onclick: () => reply(item.id, { allow: true, always: true }) }, `Allow for this chat: ${covers(item.always)}`),
            button(isPlan ? 'Change it' : 'Do not allow', no), why)
        : make('p', { className: 'answered' }, item.answer?.allow ? 'Started.' : 'Not started.'))
  }

  const drawQuestion = item => {
    const fields = item.input.questions.map((question, number) => {
      const name = `${item.id}-${number}`
      const type = question.multiSelect ? 'checkbox' : 'radio'
      const given = item.answer?.answers?.[question.question]
      const own = make('input', { type: 'text', placeholder: 'Something else', 'aria-label': 'Something else' })
      const choices = question.options.map(({ label }) => make('input', { type, name, value: label }))
      if (type === 'radio') { // one answer: a choice or an own one
        own.addEventListener('input', () => own.value && choices.forEach(choice => (choice.checked = false)))
        choices.forEach(choice => choice.addEventListener('change', () => (own.value = '')))
      }
      return {
        question: question.question,
        read: () => [...choices.filter(choice => choice.checked).map(choice => choice.value), own.value.trim()].filter(Boolean).join(', '),
        draw: () => make('fieldset', {}, make('legend', {}, question.question),
          ...(item.isOpen
            ? [...question.options.map(({ label, description }, index) =>
                make('label', {}, choices[index], make('span', {}, make('strong', {}, label), description && ` ${description}`))), own]
            : [make('p', { className: 'answered' }, given ?? 'Not answered.')])),
      }
    })
    const send = () => {
      const answers = Object.fromEntries(fields.map(field => [field.question, field.read()]))
      const isMissing = Object.values(answers).some(answer => !answer)
      hint.textContent = isMissing ? 'Please answer every question.' : ''
      if (!isMissing) {
        reply(item.id, { allow: true, answers })
      }
    }
    const hint = make('span', { className: 'hint', role: 'status' })
    return make('section', { className: `card ${item.isOpen ? 'open' : ''}` }, ...fields.map(field => field.draw()),
      item.isOpen && make('div', { className: 'buttons' }, button('Send answer', send, 'primary'), button('Skip', () => reply(item.id, { allow: false, message: 'The user skipped this question.' })), hint))
  }

  const SIGNS = { running: '…', done: '✓', failed: '✗', stopped: '–' }
  const drawTool = (item, old) => {
    const made = make('details', { className: `tool ${item.state}`, open: old?.open ?? false },
      make('summary', {}, make('span', { className: 'sign', title: item.state }, SIGNS[item.state]), make('strong', {}, item.tool), ` ${item.about}`))
    const fill = () => {
      if (made.open && made.children.length === 1) {
        made.append(...detail(item.tool, item.input), ...(item.result ? [make('pre', { className: 'result' }, item.result)] : []))
      }
    }
    made.addEventListener('toggle', fill)
    fill()
    return made
  }

  const draw = (item, old) => {
    const made = {
      you: () => make('div', { className: 'you' }, item.text),
      text: () => markdown(item.text),
      tool: () => drawTool(item, old),
      ask: () => drawAsk(item),
      plan: () => drawAsk(item),
      question: () => drawQuestion(item),
      note: () => make('p', { className: item.isError ? 'note error' : 'note', role: item.isError ? 'alert' : 'status' }, item.text),
    }[item.kind]()
    made.dataset.id = item.id
    return made
  }

  const log = make('main', { role: 'log', 'aria-label': 'Chat' })
  const empty = make('p', { className: 'empty' })
  const status = make('span', { className: 'status', role: 'status' })
  const box = make('textarea', { rows: 3, placeholder: 'What do you want done?', 'aria-label': 'Message' })
  const mode = make('select', { title: 'When it asks for your approval', onchange: () => post('mode', { value: mode.value }) },
    ...Object.entries(MODES).map(([value, name]) => make('option', { value }, name)))
  const model = make('select', { title: 'Model', onchange: () => post('model', { value: model.value || null }) })
  const sendButton = button('Send', () => send(), 'primary')
  const stopButton = button('Stop', () => post('stop'))
  const hint = make('p', { className: 'hint', hidden: true }, 'You can watch this worker and stop it. To change something, write to the chat that started the task.')
  document.body.append(log, make('footer', {}, box, hint, make('div', { className: 'buttons' }, sendButton, stopButton, status, make('span', { className: 'space' }), mode, model)))

  const saved = vscode.getState()
  box.value = saved?.draft ?? ''
  const keep = fields => vscode.setState({ ...vscode.getState(), ...fields })
  const send = () => {
    const text = box.value.trim()
    if (text) {
      post('send', { text })
      box.value = ''
      keep({ draft: '' })
      log.scrollTop = log.scrollHeight
    }
  }
  box.addEventListener('input', () => keep({ draft: box.value }))
  box.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      send()
    }
  })

  const elements = new Map()
  const showItems = items => {
    const isAtEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 60
    for (const item of items) {
      const old = elements.get(item.id)
      const made = draw(item, old)
      if (old) {
        old.replaceWith(made)
      } else {
        log.append(made)
      }
      elements.set(item.id, made)
    }
    empty.hidden = elements.size > 0
    if (isAtEnd) {
      log.scrollTop = log.scrollHeight
    }
  }

  const showState = state => {
    status.textContent = state.about ?? STATES[state.is]
    status.className = `status ${state.is}`
    stopButton.hidden = state.is === 'idle'
    hint.hidden = !state.isWorker
    box.hidden = sendButton.hidden = mode.hidden = model.hidden = state.isWorker ?? false
    if (state.isWorker) {
      empty.textContent = 'This worker has not started.'
      return
    }
    mode.value = state.mode
    empty.textContent = `A chat in ${state.folder}`
    const names = state.models.some(({ value }) => value === 'default') ? state.models : [{ value: '', name: 'Default model' }, ...state.models]
    const options = names.map(({ value, name, about }) => make('option', { value }, about ? `${name}: ${about}` : name))
    if (options.length !== model.length || options.some((option, index) => !option.isEqualNode(model[index]))) {
      model.replaceChildren(...options) // only when it is different, because this closes an open menu
    }
    model.value = state.model ?? names[0].value
  }

  window.addEventListener('message', ({ data }) => {
    if (data.type === 'all') {
      elements.clear()
      log.replaceChildren(empty)
      showItems(data.items)
      log.scrollTop = log.scrollHeight
      box.focus()
    }
    if (data.type === 'items') {
      showItems(data.items)
    }
    if (data.type === 'unsent') {
      box.value = [data.text, box.value].filter(Boolean).join('\n')
      keep({ draft: box.value })
    }
    if (data.state) {
      showState(data.state)
      keep(data.saved)
    }
  })
  post('ready')
})()
