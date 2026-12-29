import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, capabilities } from '../wire.mjs'

const args = { recipient: 'reviewer', message: 'Check this draft', token: 'review-1' }
function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'postbox-extensions-'))
  const sessions = new Set()
  const start = (role = 'client', actor = 'editor') => {
    const session = connect(home, role, actor)
    sessions.add(session)
    return session
  }
  t.after(async () => {
    await Promise.all([...sessions].map(x => x.close()))
    rmSync(home, { recursive: true, force: true })
  })
  return { start, client: start(), worker: start('worker', 'reviewer') }
}
const value = r => JSON.parse(r.content[0].text)
const input = (key, answer) => ({ [key]: { action: 'accept', content: { answer } } })

test('discover extensions, opt out, and negotiate each call separately', async t => {
  const { client, worker } = setup(t)
  const discover = async x => (await x.rpc('server/discover')).capabilities.extensions
  assert.ok((await discover(client))['io.modelcontextprotocol/tasks'])
  assert.ok((await discover(worker))['io.modelcontextprotocol/events'])
  assert.ok(!(await discover(worker))['io.modelcontextprotocol/tasks'])
  const events = (await worker.rpc('events/list')).events
  assert.deepEqual(events[0].delivery.sort(), ['poll', 'push'])
  const native = await client.tool('send_request', args)
  assert.equal(native.resultType, 'task')
  assert.equal(native.status, 'working')
  assert.equal((await client.tool('send_request', args)).taskId, native.taskId)
  const plain = await client.tool('send_request', { ...args, token: 'other' }, {})
  assert.equal(plain.resultType, 'complete')
  assert.equal(value(plain).status, 'open')
  const immediate = await client.tool('send_request', { ...args, queueOnly: true, token: 'offline' })
  assert.equal(immediate.resultType, 'complete')
  assert.equal(value(await worker.tool('inbox')).length, 3)
  await assert.rejects(client.rpc('tasks/get', { taskId: native.taskId }, {}), /-32021/)
})

test('a new sender process can answer a form, then read the completed task', async t => {
  const { client, worker, start } = setup(t)
  const { taskId } = await client.tool('send_request', args)
  const [{ id }] = value(await worker.tool('inbox'))
  await worker.tool('post_progress', { id, message: 'Reading' })
  assert.equal((await client.rpc('tasks/get', { taskId })).statusMessage, 'Reading')
  await worker.tool('ask_question', { id, message: 'Which version?' })
  const first = await client.rpc('tasks/get', { taskId })
  assert.equal(first.status, 'input_required')
  const [key] = Object.keys(first.inputRequests)
  assert.equal(first.inputRequests[key].method, 'elicitation/create')
  await client.close()
  const editor = start()
  const answer = (key, text) => editor.rpc('tasks/update', { taskId, inputResponses: input(key, text) })
  assert.equal((await editor.tool('send_request', args)).taskId, taskId)
  await assert.rejects(answer(key, ' '), /answer/)
  await answer(key, 'Latest')
  assert.equal(value(await worker.tool('read_request', { id })).events.at(-1).message, 'Latest')
  await worker.tool('ask_question', { id, message: 'Which chapter?' })
  await answer(key, 'Stale')
  const second = await editor.rpc('tasks/get', { taskId })
  const [next] = Object.keys(second.inputRequests)
  assert.notEqual(key, next)
  await answer(next, 'Intro')
  await worker.tool('reply', { id, message: 'Looks good.' })
  await editor.rpc('tasks/cancel', { taskId })
  const done = await editor.rpc('tasks/get', { taskId })
  assert.equal(done.status, 'completed')
  assert.deepEqual(value(done.result), { id, status: 'done', reply: 'Looks good.' })
})

test('access is actor scoped and cancellation removes pending work', async t => {
  const { client, worker, start } = setup(t)
  const other = start('client', 'someone-else')
  const { taskId } = await client.tool('send_request', args)
  const [{ id }] = value(await worker.tool('inbox'))
  for (const method of ['tasks/get','tasks/cancel','tasks/update']) {
    await assert.rejects(other.rpc(method, { taskId, ...(method === 'tasks/update' && { inputResponses: input('q1','wrong') }) }), /Task not found/)
  }
  await client.rpc('tasks/cancel', { taskId })
  assert.equal((await client.rpc('tasks/get', { taskId })).status, 'cancelled')
  assert.deepEqual(value(await worker.tool('inbox')), [])
  assert.equal((await worker.tool('reply', { id, message: 'too late' })).isError, true)
})

test('a client without forms gets a stable handoff to ordinary tools', async t => {
  const { client, worker } = setup(t)
  const { taskId } = await client.tool('send_request', args, { extensions: capabilities.extensions })
  const [{ id }] = value(await worker.tool('inbox'))
  await worker.tool('ask_question', { id, message: 'Which chapter?' })
  const done = await client.rpc('tasks/get', { taskId })
  assert.equal(done.status, 'completed')
  assert.equal(value(done.result).question, 'Which chapter?')
  await client.tool('answer_question', { id, message: 'Intro' })
  await worker.tool('reply', { id, message: 'Good' })
  assert.deepEqual(await client.rpc('tasks/get', { taskId }), done)
  assert.equal(value(await client.tool('check_reply', { id })).status, 'done')
})

test('event cursors survive restart, page, and exclude unrelated mail and progress', async t => {
  const { client, worker, start } = setup(t)
  const baseline = await worker.poll()
  const initial = await client.poll()
  await client.tool('send_request', { recipient: 'someone', message: 'private' })
  for (const token of ['a','b']) await client.tool('send_request', { ...args, token })
  const first = await worker.poll(baseline.cursor, { maxEvents: 1 })
  assert.equal(first.hasMore, true)
  assert.equal(first.events.length, 1)
  await worker.close()
  const next = start('worker','reviewer')
  const replay = await next.poll(baseline.cursor)
  assert.equal(replay.events[0].eventId, first.events[0].eventId)
  const second = await next.poll(first.cursor)
  assert.equal(second.events.length, 1)
  const { id } = second.events[0].data
  assert.deepEqual(second.events[0].data, { id, kind: 'request' })
  assert.equal((await next.poll(second.cursor)).events.length, 0)
  await next.tool('post_progress', { id, message: 'looking' })
  await next.tool('ask_question', { id, message: 'which?' })
  await client.tool('answer_question', { id, message: 'all' })
  await next.tool('reply', { id, message: 'Done' })
  assert.deepEqual((await client.poll(initial.cursor)).events.map(e => e.data.kind), ['question','reply'])
  assert.deepEqual((await next.poll(second.cursor)).events.map(e => e.data.kind), ['answer'])
})

test('push can notify a connected worker without a model polling', async t => {
  const { client, worker } = setup(t)
  worker.send('events/stream', { name: 'postbox.inbox', arguments: {}, cursor: null })
  const active = await worker.next()
  assert.equal(active.method, 'notifications/events/active', JSON.stringify(active))
  await client.tool('send_request', args)
  const event = await worker.next()
  assert.equal(event.method, 'notifications/events/event', JSON.stringify(event))
  assert.equal(event.params.data.kind, 'request')
})

test('declining a form ends the task and a late answer cannot reopen it', async t => {
  const { client, worker } = setup(t)
  const { taskId } = await client.tool('send_request', args)
  const [{ id }] = value(await worker.tool('inbox'))
  await worker.tool('ask_question', { id, message: 'Continue?' })
  const { inputRequests } = await client.rpc('tasks/get', { taskId })
  const [key] = Object.keys(inputRequests)
  await client.rpc('tasks/update', { taskId, inputResponses: { [key]: { action: 'decline' } } })
  await client.rpc('tasks/update', { taskId, inputResponses: input(key, 'yes') })
  assert.equal((await client.rpc('tasks/get', { taskId })).status, 'cancelled')
  assert.equal(value(await worker.tool('read_request', { id })).status, 'cancelled')
  assert.deepEqual(value(await worker.tool('inbox')), [])
})
