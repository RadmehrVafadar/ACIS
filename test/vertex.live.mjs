import assert from 'node:assert/strict'
import test from 'node:test'
import { answer } from '../server/coach.mjs'
import { createVertexCoach } from '../server/vertex.mjs'

test('the hosted coach receives a live Gemini reply using Google Cloud ADC', async t => {
  const vertex = createVertexCoach()
  assert.ok(vertex, 'Set ACIS_VERTEX_PROJECT, ACIS_VERTEX_LOCATION and ACIS_VERTEX_MODEL.')
  const reply = await answer(
    { ownerUid: 'smoke', prompt: 'Investigate a failing unit test.' },
    { provider: 'gemini', message: 'In one short sentence, what should I inspect first?' },
    [], AbortSignal.timeout(90000), vertex,
  )
  assert.ok(reply.trim())
  t.diagnostic(`${process.env.ACIS_VERTEX_PROJECT} / ${process.env.ACIS_VERTEX_LOCATION} / ${vertex.model}: ${reply}`)
})
