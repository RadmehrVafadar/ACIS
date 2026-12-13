import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import test from 'node:test'
import { applicationDefault } from 'firebase-admin/app'
import { HostedSessions } from '../server/hosted.mjs'
import { wakeApplication, wakeConfig } from '../server/wake.mjs'
import { studioMachine } from '../server/studio-machine.mjs'

const origin = 'https://studio.radmehr.ca'
const env = { ACIS_APP_ORIGIN: origin, ACIS_FIREBASE_PROJECT_ID: 'acis-beta',
  ACIS_FIREBASE_API_KEY: 'public', ACIS_INVITES_SECRET: 'projects/acis-beta/secrets/studio-invites',
  ACIS_GCP_PROJECT: 'acis-beta', ACIS_GCP_ZONE: 'us-central1-a', ACIS_GCP_VM: 'studio',
  ACIS_VM_IP: '192.0.2.1' }

async function listen(t, app) {
  const server = http.createServer(app).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return server.address().port
}

test('studio keeps its URL while cold and only a fresh invited Google sign-in can start the VM', async t => {
  const config = wakeConfig(env)
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'acis-wake-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const dist = path.join(dir, 'dist')
  await fs.mkdir(dist)
  await fs.writeFile(path.join(dist, 'index.html'), 'Studio sign-in')
  const invites = path.join(dir, 'invites.txt')
  await fs.writeFile(invites, 'Learner@example.test\n')
  const sessions = new HostedSessions({ ...config, inviteSecret: undefined, invites }, {
    async verifyIdToken(id, checkRevoked) {
      assert.equal(checkRevoked, true)
      if (id === 'revoked') throw Object.assign(new Error(), { code: 'auth/id-token-revoked' })
      return { uid: id, email: id === 'visitor' ? 'other@example.test' : 'learner@example.test',
        email_verified: id !== 'unverified', firebase: { sign_in_provider: id === 'password' ? 'password' : 'google.com' },
        auth_time: Date.now() / 1000 - (id === 'stale' ? 600 : 0) }
    },
  })
  let state = 'powered off'
  const received = []
  const upstream = await listen(t, async (req, res) => {
    if (state === 'powered off') { req.socket.destroy(); return }
    if (state === 'booting') { res.writeHead(502).end(); return }
    const body = []
    for await (const chunk of req) body.push(chunk)
    received.push({ url: req.url, headers: req.headers, body: Buffer.concat(body).toString() })
    if (req.url === '/api/session' && req.method === 'POST')
      res.setHeader('set-cookie', '__Host-acis-session=live; Secure; HttpOnly; Path=/')
    if (req.url === '/api/catalog') res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"Store offline"}')
    else res.end(req.url === '/api/health' ? '{"app":"acis"}' : 'live studio')
  })
  const starts = t.mock.fn(async () => {})
  const connect = options => http.request({ ...options, hostname: '127.0.0.1', port: upstream })
  const port = await listen(t, wakeApplication({ config, sessions, start: starts, dist, connect }))
  const visit = (url, options = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: url, method: options.method,
      headers: { host: new URL(origin).host, ...options.headers } }, async res => {
      resolve(new Response(await buffer(res), { status: res.statusCode, headers: res.headers }))
    })
    req.on('error', reject).end(options.body)
  })
  const login = (token, route = '/api/wake', originHeader = origin) => visit(route, {
    method: 'POST', headers: { origin: originHeader, 'content-type': 'application/json' },
    body: JSON.stringify({ idToken: token }),
  })
  assert.equal(await (await visit('/?attempt=saved')).text(), 'Studio sign-in')
  assert.equal((await (await visit('/api/session')).json()).user, null)
  assert.equal((await visit('/api/health')).status, 503)
  assert.equal((await visit('/api/wake')).status, 405)
  assert.equal((await visit('/', { headers: { host: 'other.example.com' } })).status, 403)
  assert.equal((await login('learner', '/api/wake', 'https://other.example.com')).status, 403)
  for (const id of ['visitor', 'unverified', 'password', 'stale', 'revoked']) {
    assert.ok([401, 403].includes((await login(id)).status), id)
  }
  assert.deepEqual(await (await login('learner', '/api/session')).json(), { wakeRequired: true })
  assert.equal(starts.mock.callCount(), 0)
  const waking = await login('learner')
  assert.equal(waking.status, 202)
  assert.equal(waking.headers.get('set-cookie'), null)
  assert.equal(starts.mock.callCount(), 1)
  await fs.writeFile(invites, '')
  assert.equal((await login('learner')).status, 403)
  state = 'booting'
  assert.equal((await visit('/api/health')).status, 503)
  state = 'online'
  assert.deepEqual(await (await visit('/api/health')).json(), { app: 'acis' })
  assert.match((await login('learner', '/api/session')).headers.get('set-cookie'), /HttpOnly/)
  assert.equal(received.at(-1).body, '{"idToken":"learner"}')
  const response = await visit('/api/catalog', { headers: { cookie: '__Host-acis-session=live', 'x-acis-tab': 'tab' } })
  assert.equal(response.status, 503)
  assert.equal((await response.json()).error, 'Store offline')
  assert.equal(received.at(-1).headers.host, new URL(origin).host)
  assert.equal(received.at(-1).headers['x-acis-tab'], 'tab')
  assert.equal(received.at(-1).headers.cookie, '__Host-acis-session=live')
  assert.equal(await (await visit('/?attempt=saved')).text(), 'live studio')
  assert.equal(starts.mock.callCount(), 1)
})

test('public signup lets an uninvited verified Google account wake the VM', async t => {
  const config = wakeConfig({ ...env, ACIS_INVITES_SECRET: undefined, ACIS_PUBLIC_SIGNUP: 'true' })
  const sessions = new HostedSessions(config, {
    verifyIdToken: async id => ({ uid: id, email: 'visitor@example.test', email_verified: id === 'verified',
      firebase: { sign_in_provider: 'google.com' }, auth_time: Date.now() / 1000 }),
  })
  const start = t.mock.fn(async () => {})
  const port = await listen(t, wakeApplication({ config, sessions, start }))
  const wake = idToken => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: '/api/wake', method: 'POST',
      headers: { host: config.app.host, origin, 'content-type': 'application/json' } }, res => {
      res.resume()
      res.once('end', () => resolve(res.statusCode))
    })
    req.on('error', reject).end(JSON.stringify({ idToken }))
  })
  assert.equal(await wake('unverified'), 403)
  assert.equal(start.mock.callCount(), 0)
  assert.equal(await wake('verified'), 202)
  assert.equal(start.mock.callCount(), 1)
})

test('concurrent visitors and Cloud Run replicas share one start operation per stopped boot', async () => {
  const config = wakeConfig(env)
  let status = 'TERMINATED', lastStopTimestamp = '2026-01-01T01:00:00Z'
  const starts = []
  const request = async (url, options) => {
    assert.equal(new URL(url).pathname.split('/instances/')[1].split('/')[0], 'studio')
    if (options.method === 'POST') {
      starts.push(new URL(url).searchParams.get('requestId'))
      return Response.json({ status: 'PENDING' })
    }
    return Response.json({ status, id: '90875', lastStopTimestamp })
  }
  const start = studioMachine(config, request)
  await Promise.all([start(), start(), studioMachine(config, request)()])
  assert.equal(starts.length, 2)
  assert.match(starts[0], /^[\da-f-]{36}$/)
  assert.equal(starts[0], starts[1])
  for (status of ['STAGING', 'PROVISIONING', 'RUNNING', 'PENDING_STOP', 'STOPPING']) await start()
  assert.equal(starts.length, 2)
  status = 'TERMINATED'
  lastStopTimestamp = '2026-01-01T04:00:00Z'
  await start()
  assert.notEqual(starts[2], starts[0])
  status = 'SUSPENDED'
  await assert.rejects(start(), /SUSPENDED/)
})

test('only three distinct workspace requests on a stopped boot select eight seats and quiet boots return to two', async () => {
  let status = 'TERMINATED', machineType = 'e2-medium', generation = 1
  const changes = [], boots = []
  const config = wakeConfig({ ...env, ACIS_DEMAND_SCALING: 'true' })
  const start = studioMachine(config, async (url, options) => {
    if (options.method !== 'POST') return Response.json({ status, id: '1', lastStopTimestamp: String(generation),
      machineType: 'https://compute.googleapis.com/compute/v1/projects/acis-beta/zones/us-central1-a/machineTypes/' + machineType })
    assert.equal(status, 'TERMINATED')
    if (url.includes('/setMachineType')) {
      assert.equal(options.headers['content-type'], 'application/json')
      const next = JSON.parse(options.body).machineType
      assert.match(next, /^zones\/us-central1-a\/machineTypes\/e2-(standard-8|medium)$/)
      changes.push(machineType = next.split('/').at(-1))
    } else {
      assert.match(url, /\/start\?requestId=/)
      boots.push(machineType)
      status = 'STAGING'
    }
    return Response.json({ status: 'DONE' })
  }, async () => {})
  await Promise.all([start('alice'), start('alice'), start('bob'), start()])
  assert.deepEqual(changes, [])
  assert.deepEqual(boots, ['e2-medium'])
  status = 'RUNNING'
  await Promise.all(['alice', 'bob', 'cindy'].map(start))
  assert.deepEqual(changes, [])
  status = 'TERMINATED'
  generation++
  await Promise.all(['alice', 'bob', 'cindy', 'cindy'].map(start))
  assert.deepEqual(changes, ['e2-standard-8'])
  status = 'TERMINATED'
  generation++
  await start()
  assert.deepEqual(boots, ['e2-medium', 'e2-standard-8', 'e2-medium'])
})

test('a failed return to the small VM never starts the larger one', async () => {
  const config = wakeConfig({ ...env, ACIS_DEMAND_SCALING: 'true' })
  let starts = 0
  const start = studioMachine(config, async (url, options) => {
    if (url.includes('/setMachineType')) return new Response(null, { status: 403 })
    if (options.method === 'POST') starts++
    return Response.json({ status: 'TERMINATED', id: '2', machineType: 'zones/us-central1-a/machineTypes/e2-standard-8' })
  }, async () => {})
  await assert.rejects(start('alice'), /resize/)
  assert.equal(starts, 0)
})

test('failed Compute Engine calls can be retried without leaving a pending start', async () => {
  let available = false
  const start = studioMachine(wakeConfig(env), async (_url, options) => {
    if (options.method === 'POST') return Response.json({ error: { errors: [{ code: 'ZONE_RESOURCE_POOL_EXHAUSTED' }] } })
    return available ? Response.json({ status: 'TERMINATED', id: '1', lastStopTimestamp: 'now' }) : new Response(null, { status: 403 })
  })
  await assert.rejects(start(), /check the studio VM/)
  available = true
  await assert.rejects(start(), /could not start/)
})

test('a completed failed start replayed by Compute Engine gets a fresh retry ID', async () => {
  const ids = []
  const start = studioMachine(wakeConfig(env), async (url, options) => {
    if (options.method !== 'POST') return Response.json({ id: '875', status: 'TERMINATED', lastStopTimestamp: 'before' })
    ids.push(new URL(url).searchParams.get('requestId'))
    return ids.length === 1 ? Response.json({ status: 'DONE', error: { errors: [{ code: 'ZONE_RESOURCE_POOL_EXHAUSTED' }] } })
      : Response.json({ status: 'PENDING' })
  })
  await start()
  assert.equal(ids.length, 2)
  assert.notEqual(ids[0], ids[1])
})

test('the gateway requires a fixed VM address and the shared invite source', () => {
  const config = wakeConfig(env)
  assert.equal(config.app.origin, origin)
  for (const override of [{ ACIS_VM_IP: 'studio.radmehr.ca' }, { ACIS_GCP_VM: '../other' },
    { ACIS_INVITES_SECRET: '' }, { ACIS_APP_ORIGIN: 'http://studio.radmehr.ca' },
    { FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099' }])
    assert.throws(() => wakeConfig({ ...env, ...override }))
})

test('wake checks the latest shared invitation even after a successful login and fails closed on secret outages', async t => {
  const claims = { uid: '1', email: 'learner@example.test', email_verified: true,
    auth_time: Date.now() / 1000, firebase: { sign_in_provider: 'google.com' } }
  const sessions = new HostedSessions(wakeConfig(env), { verifyIdToken: async () => claims })
  t.mock.method(applicationDefault(), 'getAccessToken', async () => ({ access_token: 'service-identity' }))
  let list = claims.email
  const reads = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://secretmanager.googleapis.com/v1/projects/acis-beta/secrets/studio-invites/versions/latest:access')
    assert.equal(options.headers.authorization, 'Bearer service-identity')
    if (list === null) return new Response(null, { status: 503 })
    return Response.json({ payload: { data: Buffer.from(list).toString('base64') } })
  })
  await sessions.verifyLogin('token')
  await sessions.approved(claims)
  assert.equal(reads.mock.callCount(), 1)
  list = ''
  await assert.rejects(sessions.verifyLogin('token'), { status: 403 })
  list = null
  await assert.rejects(sessions.verifyLogin('token'), { status: 503 })
})
