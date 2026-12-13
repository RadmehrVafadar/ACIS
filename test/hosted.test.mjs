import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { applicationDefault } from 'firebase-admin/app'
import { Attempts } from '../server/attempts.mjs'
import { HostedSessions, hostedConfig } from '../server/hosted.mjs'
import { controllerServer, listen } from '../server/http.mjs'

async function start(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return server.address().port
}

function request(port, host, url, { method = 'GET', cookie, origin, body, form, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: url, method, headers: {
      host, ...(cookie && { cookie }), ...(origin && { origin }), ...headers,
      ...(body && { 'content-type': 'application/json' }),
      ...(form && { 'content-type': 'application/x-www-form-urlencoded' }),
    } }, res => {
      let text = ''
      res.setEncoding('utf8').on('data', part => { text += part })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text,
        json: () => JSON.parse(text) }))
    })
    req.on('error', reject)
    req.end(form || (body && JSON.stringify(body)))
  })
}

const host = 'studio.example.test'
const origin = 'https://' + host

test('hosted configuration requires HTTPS, sibling workspace origins and persistent paths', t => {
  const valid = { ACIS_APP_ORIGIN: origin, ACIS_WORKSPACE_DOMAIN: 'work.example.test',
    ACIS_DATA_DIR: os.tmpdir(), ACIS_ALLOWED_EMAILS_FILE: path.join(os.tmpdir(), 'invites'),
    ACIS_FIREBASE_PROJECT_ID: 'acis-beta', ACIS_FIREBASE_API_KEY: 'public-web-key' }
  assert.equal(hostedConfig(valid).maxWorkbenches, 2)
  const capacity = () => hostedConfig({ ...valid, ACIS_DEMAND_SCALING: 'true' }).maxWorkbenches
  const cpus = t.mock.method(os, 'availableParallelism', () => 2)
  const memory = t.mock.method(os, 'totalmem', () => 4 * 1024 ** 3)
  assert.equal(capacity(), 2)
  cpus.mock.mockImplementation(() => 8)
  assert.equal(capacity(), 2)
  memory.mock.mockImplementation(() => 31 * 1024 ** 3)
  assert.equal(capacity(), 8)
  assert.equal(hostedConfig({ ...valid, ACIS_DEMAND_SCALING: 'true', ACIS_MAX_WORKBENCHES: '2' }).maxWorkbenches, 2)
  assert.equal(hostedConfig(valid).maxWorkbenches, 2)
  for (const override of [
    { ACIS_APP_ORIGIN: 'http://' + host }, { ACIS_WORKSPACE_DOMAIN: host },
    { ACIS_WORKSPACE_DOMAIN: 'work.another.test' }, { ACIS_MAX_WORKBENCHES: '0' },
    { ACIS_DATA_DIR: '' }, { ACIS_ALLOWED_EMAILS_FILE: 'relative' }, { ACIS_FIREBASE_API_KEY: '' },
    { FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099' },
  ]) assert.throws(() => hostedConfig({ ...valid, ...override }))
})

test('the hosted controller shuts down cleanly with fixed interview chat', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acis-shutdown-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  // The unit suite runs before the UI build.
  const exists = fs.existsSync
  t.mock.method(fs, 'existsSync', file => String(file).endsWith(path.join('dist', 'index.html')) || exists(file))
  const host = await listen(0, { config: { dataDir, maxWorkbenches: 2 } })
  await host.close()
  assert.equal(host.server.listening, false)
})

async function fixture(t, upstream, publicSignup = false, maxWorkbenches = 2) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acis-hosted-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const invites = path.join(dir, 'invites')
  fs.writeFileSync(invites, 'Alice@EXAMPLE.test\nbob@example.test\n')
  const config = hostedConfig({ ACIS_APP_ORIGIN: origin, ACIS_WORKSPACE_DOMAIN: 'work.example.test',
    ACIS_DATA_DIR: dir, ACIS_FIREBASE_PROJECT_ID: 'acis-beta',
    ...(publicSignup ? { ACIS_PUBLIC_SIGNUP: 'true' } : { ACIS_ALLOWED_EMAILS_FILE: invites }),
    ACIS_FIREBASE_API_KEY: 'public-web-key' })
  const claims = (uid) => ({ uid, email: uid + '@example.test', email_verified: uid !== 'unverified',
    auth_time: Math.floor(Date.now() / 1000) - (uid === 'stale' ? 3600 : 0),
    firebase: { sign_in_provider: uid === 'password' ? 'password' : 'google.com' } })
  const sessions = new HostedSessions(config, {
    verifyIdToken: async (id, revoked) => {
      assert.equal(revoked, true)
      if (id === 'invalid') throw Object.assign(new Error('invalid'), { code: 'auth/invalid-id-token' })
      return claims(id)
    },
    createSessionCookie: async id => id,
    verifySessionCookie: async id => claims(id),
  })
  const store = new Attempts({
    prepare: async () => ({ key: 'a'.repeat(48), editorUrl: upstream + '/' + 'a'.repeat(48) + '/?folder=/workspace',
      previews: [{ port: 8000, label: 'Blog', url: upstream + '/' }, { port: 8080, label: 'API', url: upstream + '/api/' }] }),
    startApp: async () => {}, saveEditors: async () => {}, dispose: async () => {},
  }, { hosted: true, maxWorkbenches, dir: path.join(dir, 'attempts') })
  const server = controllerServer(store, sessions)
  const port = await start(t, server)
  const site = (url, opts = {}) => request(port, host, url, opts)
  const login = async idToken => {
    const res = await site('/api/session', { method: 'POST', origin, body: { idToken } })
    assert.equal(res.status, 200, res.text)
    const [cookie] = res.headers['set-cookie']
    for (const flag of ['HttpOnly', 'Secure', 'Path=/', 'SameSite=']) assert.ok(cookie.includes(flag))
    assert.doesNotMatch(cookie, /;\s*Domain=/i)
    return cookie.split(';')[0]
  }
  return { site, login, port, store, invites, sessions }
}

test('hosted API accepts only invited Google sessions and scopes every attempt route', async t => {
  const { site, login, store, invites } = await fixture(t, 'http://127.0.0.1:9000')
  assert.equal((await site('/api/catalog')).status, 401)
  assert.equal((await site('/API/catalog')).status, 401)
  assert.equal((await site('/api/session')).json().user, null)
  fs.appendFileSync(invites, 'password@example.test\nunverified@example.test\nstale@example.test\n')
  for (const idToken of ['uninvited', 'unverified', 'password', 'stale', 'invalid']) {
    const res = await site('/api/session', { method: 'POST', origin, body: { idToken } })
    assert.ok([401, 403].includes(res.status), idToken + ': ' + res.status)
    assert.equal(res.headers['set-cookie'], undefined)
  }
  const alice = await login('alice'), bob = await login('bob')
  for (const other of [undefined, 'https://another.example.test']) {
    assert.equal((await site('/api/attempts', { method: 'POST', origin: other, cookie: alice, body: {} })).status, 403)
  }
  const created = await site('/api/attempts', { method: 'POST', origin, cookie: alice, body: { ownerUid: 'bob' } })
  assert.equal(created.status, 201, created.text)
  const { id } = created.json()
  await store.tasks.get(id)
  assert.deepEqual((await site('/api/catalog', { cookie: bob })).json().attempts, [])
  assert.deepEqual((await site('/api/catalog', { cookie: alice })).json().attempts.map(a => a.id), [id])
  for (const action of ['', '/files', '/lease', '/begin', '/run', '/test', '/submit', '/chat', '/reset', '/stop']) {
    const method = ['', '/files'].includes(action) ? 'GET' : 'POST'
    assert.equal((await site('/api/attempts/' + id + action, { method, origin, cookie: bob, body: method === 'POST' ? {} : undefined })).status, 404, action)
  }
  fs.writeFileSync(invites, 'bob@example.test\n')
  assert.equal((await site('/api/attempts/' + id, { cookie: alice })).status, 403)
  assert.equal((await site('/api/session', { method: 'DELETE', origin, cookie: bob })).status, 200)
  assert.equal((await site('/api/catalog', { cookie: bob })).status, 401)
})

test('public signup opens the hosted catalog to verified Google accounts', async t => {
  const { site, login } = await fixture(t, 'http://127.0.0.1:9000', true)
  assert.equal((await site('/api/catalog')).status, 401)
  for (const idToken of ['unverified', 'password', 'stale', 'invalid']) {
    const res = await site('/api/session', { method: 'POST', origin, body: { idToken } })
    assert.ok([401, 403].includes(res.status), idToken)
  }
  const cookie = await login('uninvited')
  assert.equal((await site('/api/catalog', { cookie })).status, 200)
})

for (const seats of [2, 8]) test(`a launch burst shares the library but keeps ${seats} reservations private`, async t => {
  const { site, login, store } = await fixture(t, 'http://127.0.0.1:9000', true, seats)
  const cookies = await Promise.all(Array.from({ length: 100 }, (_, i) => login('visitor' + i)))
  const browse = cookie => site('/api/catalog', { cookie })
  assert.equal((await browse(cookies[0])).json().availableWorkbenches, seats)
  const create = cookie => site('/api/attempts', { method: 'POST', origin, cookie, body: {} })
  const results = await Promise.all(cookies.slice(0, 12).map(create))
  assert.equal(results.filter(r => r.status === 201).length, seats)
  assert.equal(results.filter(r => r.status === 503 && r.headers['retry-after'] === '10').length, 12 - seats)
  await Promise.all(store.tasks.values())
  const read = t.mock.method(fs, 'readFileSync')
  const started = performance.now()
  const responses = await Promise.all(cookies.map(browse))
  t.diagnostic(`100 concurrent signed-in catalog requests completed in ${Math.round(performance.now() - started)} ms`)
  assert.equal(read.mock.calls.filter(c => String(c.arguments[0]).endsWith('problem.json')).length, 0)
  for (const [index, response] of responses.entries()) {
    assert.equal(response.status, 200)
    const { problems, attempts, availableWorkbenches } = response.json()
    assert.equal(availableWorkbenches, 0)
    assert.ok(problems.find(p => p.id === 'blog-django').prompt.includes('Reproduce'))
    assert.doesNotMatch(response.text, /instructor|debrief|ownerUid|variants/)
    const own = results[index]?.status === 201 ? [results[index].json().id] : []
    assert.deepEqual(attempts.map(a => a.id), own)
  }
  await store.finish(store.items.values().next().value, 'stopped')
  assert.equal((await browse(cookies.at(-1))).json().availableWorkbenches, 1)
  assert.equal((await create(cookies.at(-1))).status, 201)
  await Promise.all(store.tasks.values())
})

test('simultaneous preparations share one reservation per signed-in learner', async t => {
  const { site, login, store } = await fixture(t, 'http://127.0.0.1:9000')
  const alice = await login('alice'), bob = await login('bob')
  const prepare = (cookie, problemId) => site('/api/attempts', {
    method: 'POST', origin, cookie, body: { problemId, ownerUid: 'bob' },
  })
  const results = await Promise.all([prepare(alice, 'blog-django'), prepare(alice, 'blog-node')])
  await Promise.all(store.tasks.values())
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409])
  assert.match(results.find(r => r.status === 409).json().error, /Recent attempts/i)
  assert.equal(store.list('alice').length, 1)
  assert.equal((await prepare(bob, 'blog-node')).status, 201)
  await Promise.all(store.tasks.values())
})

test('hosted chat bypasses Gemini and retains the hourly limit', async t => {
  const previous = process.env
  process.env = { ...previous, GEMINI_API_KEY: '', ACIS_VERTEX_PROJECT: 'acis-beta',
    ACIS_VERTEX_LOCATION: 'global', ACIS_VERTEX_MODEL: 'gemini-test', ACIS_VERTEX_MAX_OUTPUT_TOKENS: '512',
    ACIS_VERTEX_REQUESTS_PER_MINUTE: '30' }
  t.after(() => { process.env = previous })
  const adc = t.mock.method(applicationDefault(), 'getAccessToken', async () => ({ access_token: 'test-adc' }))
  const generate = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://aiplatform.googleapis.com/v1/projects/acis-beta/locations/global/publishers/google/models/gemini-test:generateContent')
    assert.equal(init.headers.Authorization, 'Bearer test-adc')
    const request = JSON.parse(init.body)
    assert.equal(request.generationConfig.maxOutputTokens, 512)
    assert.deepEqual(request.labels, { acis_feature: 'coach' })
    assert.match(request.systemInstruction.parts[0].text, /coach/)
    assert.equal(request.tools, undefined)
    const input = JSON.parse(request.contents[0].parts[0].text)
    assert.deepEqual(input.files, [{ name: 'note.txt', content: 'selected context' }])
    assert.equal(input.message, 'What should I check?')
    assert.equal(input.tests, undefined)
    return Response.json({ candidates: [{ content: { parts: [{ text: 'private', thought: true }, { text: 'Read the failing assertion.' }] } }] })
  })
  const { site, login, store } = await fixture(t, 'http://127.0.0.1:9000')
  const cookie = await login('alice')
  const catalog = await site('/api/catalog', { cookie })
  const gemini = catalog.json().providers.find(p => p.id === 'gemini')
  assert.equal(gemini.available, true)
  assert.equal(gemini.model, 'gemini-test')
  assert.equal(gemini.connection, 'vertex')
  assert.doesNotMatch(catalog.text, /test-adc|acis-beta/)
  const post = (url, body) => site(url, { method: 'POST', origin, cookie, body, headers: { 'x-acis-tab': 'alice-tab' } })
  const { id } = (await post('/api/attempts', {})).json()
  await store.tasks.get(id)
  const route = '/api/attempts/' + id
  assert.equal((await post(route + '/begin', {})).status, 200)
  fs.writeFileSync(path.join(store.get(id, 'alice').workspace, 'note.txt'), 'selected context')
  const question = { model: 'old-browser-override', message: 'What should I check?', files: ['note.txt'], maxOutputTokens: 99999 }
  const reply = await post(route + '/chat', question)
  assert.equal(reply.status, 200, reply.text)
  assert.equal(reply.json().content, 'Let’s keep our focus on the task.')
  for (let i = 1; i < 20; i++) assert.equal((await post(route + '/chat', question)).status, 200)
  const limited = await post(route + '/chat', question)
  assert.equal(limited.status, 429)
  assert.match(limited.json().error, /20 coach requests/)
  assert.equal(adc.mock.callCount(), 0)
  assert.equal(generate.mock.callCount(), 0)
})

test('Firebase account revocation and session expiry invalidate an existing site session', async t => {
  const { site, login, sessions } = await fixture(t, 'http://127.0.0.1:9000')
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const alice = await login('alice'), bob = await login('bob')
  const checks = t.mock.method(sessions.auth, 'verifySessionCookie', async (id, revoked) => {
    assert.equal(revoked, true)
    if (id === 'alice') throw Object.assign(new Error('revoked'), { code: 'auth/session-cookie-revoked' })
  })
  now += 61000
  const denied = await site('/api/catalog', { cookie: alice })
  assert.equal(denied.status, 401)
  assert.equal(denied.headers['x-acis-session'], 'ended')
  now += 8 * 60 * 60 * 1000
  assert.equal((await site('/api/catalog', { cookie: bob })).status, 401)
  assert.equal(checks.mock.callCount(), 1)
})

function websocket(port, host, origin, cookie) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/socket', headers: {
      host, origin, cookie, connection: 'Upgrade', upgrade: 'websocket',
      'sec-websocket-key': 'QUJDREVGR0hJSktMTU5PUA==', 'sec-websocket-version': '13',
    } })
    req.on('error', reject)
    req.on('response', res => { res.resume(); resolve({ status: res.statusCode }) })
    req.on('upgrade', (res, socket) => resolve({ status: res.statusCode, socket }))
  })
}

test('workspace tickets authorize one owner, origin and lease for HTTP and WebSocket', async t => {
  const received = []
  const upstream = http.createServer((req, res) => {
    received.push({ url: req.url, headers: req.headers })
    res.setHeader('set-cookie', ['demo=works; Domain=example.test; Path=/', '__Host-acis-workspace=bogus; Path=/; Secure'])
    res.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'self' http://localhost:*")
    res.setHeader('clear-site-data', '"cookies"')
    if (req.url.endsWith('/redirect')) res.writeHead(302, { location: '/' + 'a'.repeat(48) + '/destination' })
    res.end('workspace')
  })
  upstream.on('upgrade', (req, socket) => {
    received.push({ url: req.url, headers: req.headers })
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    socket.on('error', () => socket.destroy())
    socket.on('end', () => socket.destroy())
  })
  const upstreamPort = await start(t, upstream)
  const { site, login, port, store, invites } = await fixture(t, 'http://127.0.0.1:' + upstreamPort)
  const alice = await login('alice'), bob = await login('bob'), tab = 'alice-tab'
  const { id } = (await site('/api/attempts', { method: 'POST', origin, cookie: alice, body: {} })).json()
  const base = '/api/attempts/' + id, headers = { 'X-ACIS-Tab': tab }
  await store.tasks.get(id)
  for (const action of ['begin', 'run']) {
    const res = await site(base + '/' + action, { method: 'POST', origin, cookie: alice, headers, body: {} })
    assert.equal(res.status, 200, res.text)
    await store.tasks.get(id)
  }
  const view = (await site(base, { cookie: alice, headers })).json()
  assert.doesNotMatch(JSON.stringify(view), /127\.0\.0\.1/)
  assert.equal(view.previews.length, 2)
  const services = [view.editorUrl, ...view.previews.map(p => p.launchUrl)]
  const hosts = new Set()
  let editor
  for (const launch of services) {
    assert.equal((await site(launch, { cookie: bob })).status, 404)
    const handoff = await site(launch, { cookie: alice })
    assert.equal(handoff.status, 200, handoff.text)
    const url = new URL(handoff.text.match(/action="([^"]+)"/)[1])
    const ticket = handoff.text.match(/name="ticket" value="([^"]+)"/)[1]
    const exchange = { method: 'POST', origin, form: 'ticket=' + ticket }
    assert.equal((await request(port, url.host, '/', { cookie: alice })).status, 401)
    assert.equal((await request(port, url.host, url.pathname, { ...exchange, origin: 'https://other.example.test' })).status, 403)
    const connected = await request(port, url.host, url.pathname, exchange)
    assert.equal(connected.status, 303, connected.text)
    assert.equal((await request(port, url.host, url.pathname, exchange)).status, 403)
    const grant = connected.headers['set-cookie'][0].split(';')[0]
    const landing = new URL(connected.headers.location)
    assert.equal(landing.origin, url.origin)
    const response = await request(port, url.host, landing.pathname + landing.search, {
      cookie: [grant, alice, 'demo=browser'].join('; '), headers: { 'x-forwarded-host': 'untrusted.test', authorization: 'Bearer private' },
    })
    assert.equal(response.status, 200)
    assert.equal(response.text, 'workspace')
    assert.deepEqual(response.headers['set-cookie'], ['demo=works; Path=/'])
    assert.equal(response.headers['clear-site-data'], undefined)
    assert.ok(response.headers['content-security-policy'].includes("frame-ancestors 'self' " + origin))
    assert.equal(received.at(-1).headers.cookie, 'demo=browser')
    assert.equal(received.at(-1).headers['x-forwarded-host'], undefined)
    assert.equal(received.at(-1).headers.authorization, undefined)
    assert.equal(received.at(-1).headers.host, '127.0.0.1:' + upstreamPort)
    if (!editor) {
      editor = { url, grant }
      assert.equal(received.at(-1).url, '/' + 'a'.repeat(48) + '/?folder=/workspace')
      assert.equal((await request(port, url.host, '/redirect', { cookie: grant })).headers.location, url.origin + '/destination')
    } else {
      assert.equal((await request(port, url.host, '/', { cookie: editor.grant })).status, 401)
      assert.equal((await request(port, url.host, '/edit', { method: 'POST', cookie: grant, origin: editor.url.origin })).status, 403)
    }
    hosts.add(url.host)
  }
  assert.equal(hosts.size, 3)
  assert.equal((await websocket(port, editor.url.host, origin, editor.grant)).status, 403)
  assert.equal((await websocket(port, editor.url.host, editor.url.origin, bob)).status, 401)
  const ws = await websocket(port, editor.url.host, editor.url.origin, editor.grant)
  assert.equal(ws.status, 101)
  try {
    assert.equal(received.at(-1).headers.origin, 'http://127.0.0.1:' + upstreamPort)
    assert.equal(received.at(-1).headers.cookie, undefined)
    const closed = once(ws.socket, 'close', { signal: AbortSignal.timeout(12000) })
    fs.writeFileSync(invites, 'bob@example.test\n')
    assert.equal((await request(port, editor.url.host, '/', { cookie: editor.grant })).status, 403)
    assert.equal((await websocket(port, editor.url.host, editor.url.origin, editor.grant)).status, 403)
    await closed
  } finally { ws.socket.destroy() }
})
