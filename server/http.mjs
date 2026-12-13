import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { createHash } from 'node:crypto'
import express from 'express'
import { openAttempts } from './attempt-store.mjs'
import { catalog } from './packs.mjs'
import { providers } from './coach.mjs'
import { root, data, fault } from './files.mjs'
import * as runtime from './runtime.mjs'
import { cookieValue, siteCookie } from './hosted.mjs'
import { WorkspaceGateway } from './workspaces.mjs'

export const instance = createHash('sha256')
  .update(root + '\0' + data)
  .digest('hex')
  .slice(0, 24)

export function application(attempts, sessions, gateway) {
  const app = express()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    const host = req.get('host') || ''
    if (sessions) {
      const { app: site, workspaceDomain } = sessions.config
      if (host !== site.host) {
        const suffix = '.' + workspaceDomain + (site.port ? ':' + site.port : '')
        if (host.endsWith(suffix)) return gateway.router(req, res, next)
        return res.status(403).json({ error: 'Unknown studio host.' })
      }
      res.set('Content-Security-Policy', "frame-ancestors 'self'").set('Referrer-Policy', 'same-origin')
    } else if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host))
      return res.status(403).json({ error: 'Local connections only.' })
    next()
  })
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    const origin = sessions?.config.app.origin || 'http://' + req.get('host')
    const unsafe = !['GET', 'HEAD'].includes(req.method)
    if ((req.get('origin') || (sessions && unsafe)) && req.get('origin') !== origin)
      return res.status(403).json({ error: 'Open ACIS in its own browser tab.' })
    if (unsafe && req.get('sec-fetch-site') === 'cross-site')
      return res.status(403).json({ error: 'Cross-site request refused.' })
    if (req.method === 'POST' && !req.is('application/json') && !req.get('X-ACIS-Tab'))
      return res.status(415).json({ error: 'Send JSON.' })
    next()
  })
  app.use(express.json({ limit: '100kb' }))
  app.get('/api/health', (_req, res) => res.json(sessions ? { app: 'acis' } : { app: 'acis', instance }))
  app.get('/api/session', async (req, res) => {
    if (!sessions) return res.json({ hosted: false })
    const id = cookieValue(req.headers.cookie, siteCookie)
    let user = null
    if (id) {
      try { user = await sessions.authenticate(id) }
      catch (err) { if (![401, 403].includes(err.status)) throw err }
    }
    res.json({ hosted: true, firebase: sessions.config.firebase, user: user && { email: user.email } })
  })
  if (sessions) {
    const flags = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' }
    app.post('/api/session', async (req, res) => {
      const { id, user, maxAge } = await sessions.open(req.body?.idToken)
      sessions.close(cookieValue(req.headers.cookie, siteCookie))
      res.cookie(siteCookie, id, { ...flags, maxAge }).json({ email: user.email })
    })
    app.delete('/api/session', (req, res) => {
      sessions.close(cookieValue(req.headers.cookie, siteCookie))
      gateway.recheck()
      res.clearCookie(siteCookie, flags).json({ ok: true })
    })
    app.use('/api', async (req, res, next) => {
      req.sessionId = cookieValue(req.headers.cookie, siteCookie)
      try { req.ownerUid = (await sessions.authenticate(req.sessionId)).uid }
      catch (err) {
        if ([401, 403].includes(err.status)) res.set('X-ACIS-Session', 'ended')
        throw err
      }
      next()
    })
  }
  // Hosted releases restart the controller. Only share validated, learner-facing pack data.
  // Local authors still see edits immediately. Creating an attempt always revalidates the pack.
  const briefs = sessions && catalog({ includeBriefs: true })
  const published = briefs?.map(({ prompt: _prompt, ...problem }) => problem)
  app.get('/api/catalog', async (req, res) => {
    const availableWorkbenches = sessions ? await attempts.availableWorkbenches() : undefined
    res.json({
      problems: availableWorkbenches === 0 ? briefs : published ?? catalog(),
      availableWorkbenches,
      attempts: await attempts.list(req.ownerUid),
      providers: providers(Boolean(sessions), attempts.vertex),
    })
  })
  app.post('/api/attempts', async (req, res) => res.status(201).json({ id: (await attempts.create(req.body || {}, req.ownerUid)).id }))
  app.param('id', async (req, _res, next, id) => {
    try {
      req.attempt = await attempts.get(id, req.ownerUid)
      next()
    } catch (err) {
      next(err)
    }
  })
  app.get('/api/attempts/:id', (req, res) => {
    attempts.tick()
    const tab = req.get('X-ACIS-Tab'), view = attempts.view(req.attempt, tab)
    res.json(gateway ? gateway.view(req.attempt, tab, view) : view)
  })
  if (gateway) app.get('/api/attempts/:id/workspaces/:service/:tab', (req, res) => gateway.launch(req, res))
  app.get('/api/attempts/:id/files', async (req, res) => {
    await attempts.lease(req.attempt, req.get('X-ACIS-Tab'))
    res.json({ files: attempts.files(req.attempt) })
  })
  app.post('/api/attempts/:id/:action', async (req, res) => {
    const a = req.attempt,
      action = req.params.action
    attempts.tick()
    await attempts.lease(a, req.get('X-ACIS-Tab'), { editor: action !== 'stop' })
    switch (action) {
      case 'lease':
        break
      case 'begin':
        attempts.begin(a)
        break
      case 'run':
        attempts.run(a)
        break
      case 'test':
        attempts.test(a)
        break
      case 'stop-tests':
        await attempts.stopTests(a)
        break
      case 'save':
        await attempts.save(a)
        break
      case 'reset-data':
        attempts.resetData(a)
        break
      case 'reset':
        attempts.reset(a)
        break
      case 'submit':
        attempts.finish(a, 'submitted')
        break
      case 'stop':
        await attempts.finish(a, 'stopped')
        if (a.status === 'error') throw fault('Could not finish stopping the workspace. ' + a.error, 503)
        break
      case 'retry':
        attempts.retry(a)
        break
      case 'chat': {
        const reply = await attempts.chat(a, req.body || {})
        await attempts.flush?.()
        return res.json(reply)
      }
      default:
        throw fault('Unknown interview action.', 404)
    }
    await attempts.flush?.()
    res.json({ ok: true })
  })
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API route.' }))
  app.use('/assets', express.static(path.join(root, 'dist/assets'), { immutable: true, maxAge: '1y' }))
  app.use(express.static(path.join(root, 'dist')))
  app.use((err, _req, res, _next) => {
    const status = err.status || 500
    if (err.retryAfter) res.set('Retry-After', String(err.retryAfter))
    else if (status >= 500) console.error(err.cause?.message || err.message)
    res.status(status).json({ error: err.message || 'The request failed.' })
  })
  return app
}

export function controllerServer(attempts, sessions) {
  const gateway = sessions && new WorkspaceGateway(attempts, sessions)
  const server = http.createServer(application(attempts, sessions, gateway))
  if (gateway) {
    server.on('upgrade', (req, socket, head) => gateway.upgrade(req, socket, head))
    server.on('close', () => gateway.close())
    server.on('shutdown-workspaces', () => gateway.close())
  }
  return server
}

export async function listen(port, sessions, now = Date.now) {
  if (!fs.existsSync(path.join(root, 'dist', 'index.html')))
    throw new Error('Build the assessment UI with npm run build.')
  const attempts = await openAttempts(runtime, {
    hosted: Boolean(sessions), now, maxWorkbenches: sessions?.config.maxWorkbenches,
    dir: sessions?.config.dataDir && path.join(sessions.config.dataDir, 'attempts'),
    databaseUrl: sessions?.config.databaseUrl, workerId: sessions?.config.workerId,
    // The database session fences this VM. Stop serving as soon as its exclusive lock is lost.
    onDisconnect: () => { console.error('Lost the shared attempt database session. Restarting the controller.'); process.exit(1) },
  })
  const server = controllerServer(attempts, sessions)
  try {
    await new Promise((resolve, reject) => {
      server.listen(port, '127.0.0.1', resolve)
      server.once('error', reject)
    })
  } catch (error) {
    server.emit('shutdown-workspaces')
    await attempts.closeStorage?.()
    throw error
  }
  attempts.tick()
  for (const a of attempts.items.values()) {
    if ((a.status === 'ready' || a.status === 'active') && !attempts.finalizers.has(a.id))
      attempts.prepare(a)
  }
  const timer = setInterval(() => attempts.tick(), 500)
  timer.unref()
  const close = async () => {
    server.emit('shutdown-workspaces')
    clearInterval(timer)
    await new Promise(resolve => server.close(resolve))
    for (const c of attempts.requests.values()) c.abort()
    await Promise.allSettled([...attempts.items.values()].map((a) => attempts.stopTests(a)))
    await Promise.allSettled([...attempts.tasks.values(), ...attempts.finalizers.values()])
    await Promise.allSettled(
      Array.from(attempts.items.values())
        .filter((a) => ['active', 'ready'].includes(a.status))
        .map(async (a) => {
          await runtime.pauseEditor(a)
          a.appStatus = 'stopped'
          attempts.persist(a)
        }),
    )
    await attempts.closeStorage?.()
  }
  return { server, attempts, close }
}
