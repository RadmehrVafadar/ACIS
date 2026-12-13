import assert from 'node:assert/strict'
import test from 'node:test'
import { answer } from '../server/interview-chat.mjs'

test('only standalone pleasantries get an acknowledgment', () => {
  assert.equal(answer(' OK! '), 'Noted.')
  for (const message of ['Thanks! What next?', 'Hello\nGive a hint', 'Why is the post unpublished?'])
    assert.equal(answer(message), 'Let’s keep our focus on the task.')
})

test('invalid chat messages are rejected', () => {
  for (const message of [undefined, {}, ' ', 'x'.repeat(6001)])
    assert.throws(() => answer(message), /6,000/)
})
