import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { Client } from 'pg'
import { Attempts } from '../server/attempts.mjs'
import { openAttempts } from '../server/attempt-store.mjs'
import { application } from '../server/http.mjs'
import { testDatabase } from './support/postgres.mjs'

const databaseTest = { skip: !process.env.ACIS_TEST_DATABASE_URL }

async function fixture(t) {
  const db = await testDatabase()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acis-storage-'))
  const stores = new Set()
  const runtime = {
    prepare: async () => ({ previews: [] }),
    pauseEditor: async () => {},
    dispose: async () => {},
    grade: async () => ({ cases: [{ name: 'saved change', passed: true }], output: 'ok' }),
  }
  async function open(workerId, dir = path.join(root, workerId)) {
    const store = await openAttempts(runtime, { hosted: true, dir, databaseUrl: db.url, workerId, maxWorkbenches: 2 })
    stores.add(store)
    return store
  }
  async function close(store) {
    try {
      await Promise.all([...store.tasks.values(), ...store.finalizers.values()])
      await store.closeStorage?.()
    } finally { stores.delete(store) }
  }
  t.after(async () => {
    try { await Promise.all([...stores].map(close)) }
    finally { await db.close(); fs.rmSync(root, { recursive: true, force: true }) }
  })
  return { open, close, runtime, root, databaseUrl: db.url }
}

test('independent controllers reserve one attempt per owner and observe the same studio capacity', databaseTest, async t => {
  const { open } = await fixture(t)
  const workers = await Promise.all([open('studio-a'), open('studio-b')])
  const raced = await Promise.allSettled(workers.map(w => w.create({ ownerUid: 'mallory' }, 'alice')))
  const winner = raced.findIndex(r => r.status === 'fulfilled')
  assert.equal(raced.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(raced[1 - winner].reason.status, 409)
  const owner = workers[winner], other = workers[1 - winner], a = raced[winner].value
  await owner.tasks.get(a.id)
  const b = await other.create({}, 'bob')
  await other.tasks.get(b.id)
  assert.equal(await owner.availableWorkbenches(), 0)
  assert.equal(await other.availableWorkbenches(), 0)
  await assert.rejects(other.create({}, 'carol'), { status: 503 })
  assert.deepEqual((await other.list('alice')).map(x => x.id), [a.id])
  assert.deepEqual(await other.list('mallory'), [])
  await assert.rejects(other.get(a.id, 'bob'), { status: 404 })
  await assert.rejects(other.get(a.id, 'alice'), { status: 409 })
  assert.equal(other.items.has(a.id), false)
  await owner.finish(a, 'stopped')
  await owner.flush()
  assert.equal(await other.availableWorkbenches(), 1)
  assert.equal(owner.items.has(a.id), false)
  assert.equal((await other.get(a.id, 'alice')).status, 'stopped')
  const again = await other.create({}, 'alice')
  assert.equal(again.seed, '1')
})

test('one hosted catalog read reports global capacity and only the signed-in history', databaseTest, async t => {
  const { open } = await fixture(t)
  const owner = await open('owner'), reader = await open('reader')
  const a = await owner.create({}, 'alice')
  await owner.tasks.get(a.id)
  await owner.flush()

  let uid = 'bob'
  const sessions = { config: {}, authenticate: async () => ({ uid }) }
  const server = application(reader, sessions).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  sessions.config.app = new URL('http://127.0.0.1:' + server.address().port)
  const query = t.mock.method(reader.client, 'query')
  async function browse() {
    const before = query.mock.callCount()
    const response = await fetch(new URL('/api/catalog', sessions.config.app))
    assert.equal(response.status, 200)
    const { attempts, availableWorkbenches } = await response.json()
    assert.equal(query.mock.callCount() - before, 1)
    return { ids: attempts.map(item => item.id), availableWorkbenches }
  }
  assert.deepEqual(await browse(), { ids: [], availableWorkbenches: 1 })
  uid = 'alice'
  assert.deepEqual(await browse(), { ids: [a.id], availableWorkbenches: 1 })
  await owner.finish(a, 'stopped')
  await owner.flush()
  assert.deepEqual(await browse(), { ids: [a.id], availableWorkbenches: 2 })
  const next = await owner.create({}, 'alice')
  await owner.tasks.get(next.id)
  await owner.flush()
  assert.deepEqual(await browse(), { ids: [next.id, a.id], availableWorkbenches: 1 })
})

test('a replacement controller recovers saved code, deadlines and graded history on the retained volume', databaseTest, async t => {
  const { open, close, root, runtime } = await fixture(t)
  const first = await open('studio')
  const a = await first.create({}, 'alice')
  await first.tasks.get(a.id)
  first.begin(a)
  const deadline = a.deadline
  a.chats.push({ id: 'saved-chat', messages: [{ role: 'user', content: 'compiler output\u0000here' }] })
  first.persist(a)
  fs.writeFileSync(path.join(a.workspace, 'my-fix.txt'), 'learner edit\n')
  await close(first)
  await assert.rejects(open('studio', path.join(root, 'empty-volume')), /volume|disk/i)
  await assert.rejects(openAttempts(runtime, { hosted: true, dir: first.dir }), /shared attempt database/)
  fs.unlinkSync(path.join(first.folder(a), 'state.json'))

  const restored = await open('studio')
  const live = await restored.get(a.id, 'alice')
  assert.equal(live.deadline, deadline)
  assert.equal(fs.readFileSync(path.join(live.workspace, 'my-fix.txt'), 'utf8'), 'learner edit\n')
  await restored.finish(live, 'submitted')
  await restored.flush()
  const reader = await open('reader')
  const review = await reader.get(a.id, 'alice')
  assert.equal(review.status, 'review')
  assert.equal(review.grade.cases[0].passed, true)
  assert.match(review.review.diff, /learner edit/)
  assert.deepEqual(review.chats, a.chats)
  await assert.rejects(open('studio'), /already|running|use/i)
})

test('a failed launch rolls back and two owners racing for the last studio slot cannot exceed capacity', databaseTest, async t => {
  const { open } = await fixture(t)
  const first = await open('a'), second = await open('b')
  await assert.rejects(first.create({ seed: 'invalid seed' }, 'alice'), /Use a seed/)
  await first.create({}, 'alice')
  const race = await Promise.allSettled([first.create({}, 'bob'), second.create({}, 'carol')])
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(race.find(r => r.status === 'rejected').reason.status, 503)
})

test('pre-limit attempts keep their history and hold one reservation until the last cleanup', databaseTest, async t => {
  const { open, runtime, root } = await fixture(t)
  const dir = path.join(root, 'studio')
  const legacy = new Attempts(runtime, { dir, hosted: true })
  const a = legacy.create({}, 'alice'), b = legacy.create({}, 'bob')
  await Promise.all(legacy.tasks.values())
  b.ownerUid = 'alice'
  legacy.persist(b)
  const imported = await open('studio'), other = await open('other')
  assert.equal((await other.list('alice')).length, 2)
  await imported.finish(await imported.get(a.id, 'alice'), 'stopped')
  await imported.flush()
  await assert.rejects(other.create({}, 'alice'), { status: 409 })
  await imported.finish(await imported.get(b.id, 'alice'), 'stopped')
  await imported.flush()
  assert.equal((await other.create({}, 'alice')).seed, '2')
})

test('migration preserves legacy history and unfinished reservations and can be repeated', databaseTest, async t => {
  const { open, close, root, runtime } = await fixture(t)
  const dir = path.join(root, 'studio')
  const legacy = new Attempts(runtime, { hosted: true, dir })
  const ended = legacy.create({}, 'alice')
  await legacy.tasks.get(ended.id)
  await legacy.finish(ended, 'stopped')
  const live = legacy.create({}, 'alice')
  await legacy.tasks.get(live.id)
  const local = new Attempts(runtime, { dir })
  const personal = local.create({})
  await local.tasks.get(personal.id)

  const migrated = await open('studio')
  const other = await open('other')
  assert.equal((await other.list('alice')).length, 2)
  await assert.rejects(other.create({}, 'alice'), { status: 409 })
  await assert.rejects(other.get(personal.id, 'alice'), { status: 404 })
  await close(migrated)
  // A previous release can finish an imported attempt and write new history during an offline rollback.
  const rolledBack = new Attempts(runtime, { hosted: true, dir })
  await rolledBack.finish(rolledBack.get(live.id, 'alice'), 'stopped')
  const extra = rolledBack.create({}, 'bob')
  await rolledBack.tasks.get(extra.id)
  const restarted = await open('studio')
  assert.equal((await restarted.list('alice')).length, 2)
  assert.equal((await restarted.get(live.id, 'alice')).status, 'stopped')
  assert.equal((await other.list('bob'))[0].id, extra.id)
  await assert.rejects(other.create({}, 'bob'), { status: 409 })
  assert.equal((await other.create({}, 'alice')).seed, '2')
})

test('a controller crash between admission and setup releases only its unfinished reservation on recovery', databaseTest, async t => {
  const { open, root, databaseUrl } = await fixture(t)
  const reader = await open('reader')
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { openAttempts } from './server/attempt-store.mjs'
    const store = await openAttempts({}, { hosted: true, dir: process.env.ACIS_TEST_VOLUME,
      workerId: 'interrupted', databaseUrl: process.env.ACIS_TEST_DATABASE_URL })
    store.writeStarter = () => process.exit(71)
    await store.create({}, 'alice')
    await store.closeStorage()
  `], { cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 15000,
    env: { ...process.env, ACIS_TEST_VOLUME: path.join(root, 'interrupted'), ACIS_TEST_DATABASE_URL: databaseUrl } })
  assert.equal(child.status, 71, child.stderr)
  const [reserved] = await reader.list('alice')
  assert.equal(reserved.status, 'preparing')
  await assert.rejects(reader.create({}, 'alice'), { status: 409 })
  await open('interrupted')
  assert.equal((await reader.get(reserved.id, 'alice')).status, 'stopped')
  await reader.create({}, 'alice')
})

test('a failed SQL update retains the slot and the disk journal replays after a restart', databaseTest, async t => {
  const { open, close, databaseUrl } = await fixture(t)
  const admin = new Client({ connectionString: databaseUrl })
  await admin.connect()
  t.after(() => admin.end())
  const owner = await open('studio')
  const other = await open('other')
  const a = await owner.create({}, 'alice')
  await owner.tasks.get(a.id)
  await owner.flush()
  await admin.query("ALTER TABLE acis_attempts ADD CONSTRAINT simulate_write_failure CHECK (summary->>'status' <> 'stopped')")
  await owner.finish(a, 'stopped')
  await assert.rejects(owner.flush(), { status: 503, message: 'Shared attempt storage is unavailable.' })
  await assert.rejects(other.create({}, 'alice'), { status: 409 })
  await assert.rejects(close(owner))
  await admin.query('ALTER TABLE acis_attempts DROP CONSTRAINT simulate_write_failure')
  await open('studio')
  assert.equal((await other.get(a.id, 'alice')).status, 'stopped')
  assert.equal((await other.create({}, 'alice')).seed, '1')
})
