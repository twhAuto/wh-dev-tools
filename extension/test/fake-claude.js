'use strict'
// Stands for Claude Code: answers each message by what it says, in the same JSON lines.
const readline = require('node:readline')

const say = message => process.stdout.write(`${JSON.stringify(message)}\n`)
const session = process.argv.includes('--resume') ? process.argv[process.argv.indexOf('--resume') + 1] : '11111111-2222-4333-8444-555555555555'
let mode = process.argv[process.argv.indexOf('--permission-mode') + 1].replace('manual', 'default')
let count = process.pid * 1000 // IDs of messages never come twice
const text = (words, helper = null) => {
  const id = `message-${++count}`
  const event = (fields) => say({ type: 'stream_event', parent_tool_use_id: helper, event: fields })
  event({ type: 'message_start', message: { id } })
  for (const word of words) {
    event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: word } })
  }
  say({ type: 'assistant', parent_tool_use_id: helper, message: { id, content: [{ type: 'text', text: words.join('') }] } })
}
const use = (id, name, input) =>
  say({ type: 'assistant', parent_tool_use_id: null, message: { id: `message-${++count}`, content: [{ type: 'tool_use', id, name, input }] } })
const result = (id, content, isError = false) =>
  say({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } })
const ask = (id, tool, input, more = {}) =>
  say({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, input, ...more } })
const done = (fields = {}) => say({ type: 'result', subtype: 'success', is_error: false, result: '', ...fields })

const task = (subtype, id) => say({ type: 'system', subtype, task_id: id })
const change = to => {
  mode = to
  say({ type: 'system', subtype: 'status', permissionMode: mode, session_id: session })
}

const scenes = {
  hello: () => (text(['Hel', 'lo']), done()),
  arguments: () => (text([JSON.stringify(process.argv.slice(2))]), done()),
  environment: () => (text([Object.keys(process.env).join(' ')]), done()),
  write: () => {
    use('tool-1', 'Write', { file_path: 'a.txt', content: 'hi' })
    ask('q1', 'Write', { file_path: 'a.txt', content: 'hi' }, { permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'localSettings' }] })
  },
  question: () => ask('q2', 'AskUserQuestion', { questions: [{ question: 'Tea?', options: [{ label: 'Yes' }] }] }),
  plan: () => ask('q3', 'ExitPlanMode', { plan: '# Plan' }),
  long: () => (use('tool-2', 'Bash', { command: 'sleep 99' }), setTimeout(() => {}, 15_000)), // goes on for a while, also without input
  helper: () => (text(['secret of the helper'], 'tool-9'), text(['mine']), done()),
  background: () => {
    task('task_started', 't1')
    done()
    setTimeout(() => task('task_notification', 't1'), 150)
    setTimeout(() => (text(['It is done']), done()), 250)
  },
  overlap: () => {
    task('task_started', 't4')
    task('task_notification', 't4') // while Claude still answers something else
    setTimeout(() => (text(['First this']), done()), 200)
    setTimeout(() => (text(['It is done']), done()), 300)
  },
  late: () => {
    task('task_started', 't5')
    done()
    setTimeout(() => task('task_notification', 't5'), 20)
    setTimeout(() => (text(['It is done']), done()), 750)
  },
  slow: () => setTimeout(() => (text(['First this']), done()), 500),
  server: () => (task('task_started', 't2'), done()),
  quiet: () => (task('task_started', 't3'), done(), setTimeout(() => task('task_notification', 't3'), 50)),
  broken: () => done({ subtype: 'error_during_execution', is_error: true, errors: ['No more tokens'] }),
  crash: () => (process.stderr.write('out of memory'), process.exit(3)),
  noise: () => (process.stdout.write('not json\n'), say({ type: 'something_new' }), text(['ok']), done()),
  other: () => say({ type: 'control_request', request_id: 'q4', request: { subtype: 'mcp_message' } }),
  later: () => setTimeout(scenes.other, 200),
  picture: () => {
    use('tool-4', 'Read', { file_path: 'a.png' })
    result('tool-4', [{ type: 'text', text: 'Small' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }])
    text(['A pot'])
    done()
  },
  foreground: () => {
    use('tool-3', 'Bash', { command: 'ls' })
    say({ type: 'system', subtype: 'task_started', task_id: 't6', tool_use_id: 'tool-3' })
    say({ type: 'system', subtype: 'task_notification', task_id: 't6', tool_use_id: 'tool-3' })
    result('tool-3', 'a.txt')
    text(['One file'])
    done()
  },
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'user') {
    say({ type: 'system', subtype: 'init', permissionMode: mode, session_id: session })
    if (process.argv.includes('--replay-user-messages')) {
      say({ ...message, isReplay: true })
    }
    const { content } = message.message
    scenes[typeof content === 'string' ? content : (content.find(({ type }) => type === 'text')?.text ?? 'hello')]()
  } else if (message.type === 'control_request') {
    const { subtype } = message.request
    const { mode: wanted, model } = message.request
    const isWrong = model === 'gone' || (wanted && !['default', 'acceptEdits', 'plan'].includes(wanted))
    const answer = subtype === 'initialize' ? { models: [{ value: 'default', displayName: 'Default', description: 'Small 2' }, { value: 'small', displayName: 'Small' }] } : {}
    say({ type: 'control_response', response: { request_id: message.request_id, ...(isWrong ? { subtype: 'error', error: 'Not possible' } : { subtype: 'success', response: answer }) } })
    if (wanted && !isWrong) {
      change(wanted)
    }
    if (subtype === 'interrupt') {
      say({ type: 'control_cancel_request', request_id: 'q1' })
      done({ subtype: 'error_during_execution', is_error: true })
    }
  } else if (message.type === 'control_response') {
    const rule = message.response.response?.updatedPermissions?.find(one => one.type === 'setMode')
    if (rule) {
      change(rule.mode)
    }
    text([JSON.stringify(message.response)])
    result('tool-1', message.response.response?.behavior === 'allow' ? 'written' : 'refused', message.response.response?.behavior !== 'allow')
    done()
  }
})
