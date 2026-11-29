import assert from 'node:assert/strict'
import test from 'node:test'
import { applicationDefault } from 'firebase-admin/app'
import { providers } from '../server/coach.mjs'
import { createVertexCoach } from '../server/vertex.mjs'

const config = { ACIS_VERTEX_PROJECT: 'acis-beta', ACIS_VERTEX_LOCATION: 'us-central1', ACIS_VERTEX_MODEL: 'gemini-test' }
const signal = new AbortController().signal

test('Vertex is opt-in for hosted practice and validates its endpoint and limits', () => {
  assert.equal(createVertexCoach({}), undefined)
  const vertex = createVertexCoach(config)
  assert.equal(providers(true).find(p => p.id === 'gemini').connection, undefined)
  const local = providers(false, vertex)
  assert.ok(local.some(p => p.id === 'codex'))
  assert.equal(local.find(p => p.id === 'gemini').connection, undefined)
  for (const [name, value] of [
    ['ACIS_VERTEX_PROJECT', ''], ['ACIS_VERTEX_LOCATION', 'untrusted.example/'],
    ['ACIS_VERTEX_MODEL', '../other'], ['ACIS_VERTEX_REQUESTS_PER_MINUTE', '0'],
    ['ACIS_VERTEX_MAX_OUTPUT_TOKENS', '2.5'],
  ]) assert.throws(() => createVertexCoach({ ...config, [name]: value }), new RegExp(name))
})

test('Vertex surfaces credential, permission, quota, model and empty-response errors safely', async t => {
  const vertex = createVertexCoach(config)
  const adc = t.mock.method(applicationDefault(), 'getAccessToken', async () => { throw new Error('private details') })
  let response
  const http = t.mock.method(globalThis, 'fetch', async () => response)
  const ask = () => vertex.generate('question', 'guide', signal)
  await assert.rejects(ask(), { status: 503, message: /VM service account/ })
  assert.equal(http.mock.callCount(), 0)
  adc.mock.mockImplementation(async () => ({ access_token: 'fixture' }))
  for (const [status, expected, message] of [
    [401, 503, /VM identity/], [403, 503, /aiplatform\.endpoints\.predict/],
    [429, 429, /quota/], [404, 502, /model and location/], [500, 502, /HTTP 500/],
  ]) {
    response = new Response('private upstream body', { status })
    await assert.rejects(ask(), err => err.status === expected && message.test(err.message) && !err.message.includes('private'))
  }
  response = Response.json({ candidates: [{ content: { parts: [{ thought: true, text: 'hidden' }] } }] })
  await assert.rejects(ask(), /no coaching message/)
})

test('the studio reserves each Vertex request before awaiting I/O and releases capacity after a rolling minute', async t => {
  const vertex = createVertexCoach({ ...config, ACIS_VERTEX_REQUESTS_PER_MINUTE: '1' })
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const adc = t.mock.method(applicationDefault(), 'getAccessToken', async () => ({ access_token: 'fixture' }))
  const http = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://us-central1-aiplatform.googleapis.com/v1/projects/acis-beta/locations/us-central1/publishers/google/models/gemini-test:generateContent')
    assert.equal(init.signal, signal)
    assert.equal(JSON.parse(init.body).generationConfig.maxOutputTokens, 1400)
    return new Response('', { status: 429 })
  })
  const ask = () => vertex.generate('question', 'guide', signal)
  const first = assert.rejects(ask(), /Vertex AI reached its quota/)
  await assert.rejects(ask(), { status: 429, message: /studio reached.*60s/ })
  await first
  now += 59999
  await assert.rejects(ask(), { status: 429, message: /studio reached.*1s/ })
  assert.equal(adc.mock.callCount(), 1)
  now++
  await assert.rejects(ask(), /Vertex AI reached its quota/)
  assert.equal(http.mock.callCount(), 2)
})
