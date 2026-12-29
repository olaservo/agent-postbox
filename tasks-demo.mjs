import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { connect } from './wire.mjs'

const home = mkdtempSync(join(tmpdir(), 'postbox-tasks-'))
const log = (...args) => console.log(...args)
const trace = process.argv.includes('--wire') ? (role, packet) => log(role, JSON.stringify(packet)) : undefined
writeFileSync(join(home, 'forms.json'), JSON.stringify({ 'Stable or preview?': ['Stable', 'Preview'] }))
const editor = connect(home, 'client', 'editor', trace)
const reviewer = connect(home, 'worker', 'reviewer', trace)
try {
  const sender = await editor.rpc('server/discover')
  const worker = await reviewer.rpc('server/discover')
  assert.ok(sender.capabilities.extensions['io.modelcontextprotocol/tasks'])
  assert.ok(worker.capabilities.extensions['io.modelcontextprotocol/events'])
  const { cursor, nextPollMs } = await reviewer.poll()
  const message = 'Check this release note: Pinecone 2.4 ships Friday at 11:30 UTC.'
  const { taskId, pollIntervalMs } = await editor.tool('send_request', { recipient: 'reviewer', message })
  log('Editor   → send_request     ', message)
  log('Server   → task             ', taskId)
  const get = async expected => {
    await delay(pollIntervalMs)
    const task = await editor.rpc('tasks/get', { taskId })
    assert.equal(task.taskId, taskId)
    assert.equal(task.status, expected)
    log('Editor   → tasks/get        ', task.status, task.statusMessage ?? '')
    return task
  }
  await delay(nextPollMs)
  const request = await reviewer.poll(cursor)
  assert.equal(request.events[0].data.kind, 'request')
  const { id } = request.events[0].data
  log('Reviewer → events/poll      ', request.events[0].data.kind, id)
  const read = async () => {
    const result = await reviewer.tool('read_request', { id })
    return JSON.parse(result.content[0].text).events.at(-1).message
  }
  log('Reviewer → read_request     ', await read())
  await reviewer.tool('post_progress', { id, message: 'Checking the schedule.' })
  await get('working')
  await reviewer.tool('ask_question', { id, message: 'Stable or preview?' })
  const { inputRequests } = await get('input_required')
  const [[key, form]] = Object.entries(inputRequests)
  log('Form     → elicitation      ', form.params.message)
  const answer = 'Stable'
  await editor.rpc('tasks/update', { taskId, inputResponses: { [key]: { action: 'accept', content: { answer } } } })
  log('Editor   → tasks/update     ', answer)
  const response = await reviewer.poll(request.cursor)
  assert.deepEqual(response.events[0].data, { id, kind: 'answer' })
  log('Reviewer → events/poll      ', response.events[0].data.kind)
  const channel = await read()
  assert.equal(channel, answer)
  const time = channel === 'Stable' ? '14:45' : '09:10'
  await reviewer.tool('reply', { id, message: 'Pinecone 2.4 ships Friday at ' + time + ' UTC.' })
  const { result } = await get('completed')
  const final = JSON.parse(result.content[0].text)
  assert.deepEqual(final, { id, status: 'done', reply: 'Pinecone 2.4 ships Friday at 14:45 UTC.' })
  log('Result   → editor           ', final.reply)
} finally {
  await Promise.all([editor.close(), reviewer.close()])
  rmSync(home, { recursive: true, force: true })
}
