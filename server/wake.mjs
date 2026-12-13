import https from 'node:https'
import { isIPv4 } from 'node:net'
import path from 'node:path'
import express from 'express'
import { root } from './files.mjs'
import { identityConfig } from './hosted.mjs'

export function wakeConfig(env = process.env) {
  const identity = identityConfig(env)
  if (!identity.publicSignup && !identity.inviteSecret)
    throw new Error('Set ACIS_INVITES_SECRET to the same secret as the hosted controller.')
  const { ACIS_GCP_PROJECT: project, ACIS_GCP_ZONE: zone, ACIS_GCP_VM: vmName, ACIS_VM_IP: ip } = env
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project || '') || !/^[a-z]+-[a-z]+[0-9]+-[a-z]$/.test(zone || '') ||
      !/^[a-z](?:[-a-z0-9]{0,61}[a-z0-9])?$/.test(vmName || '') || !isIPv4(ip || ''))
    throw new Error('Set ACIS_GCP_PROJECT, ACIS_GCP_ZONE, ACIS_GCP_VM and the reserved IPv4 ACIS_VM_IP.')
  return { ...identity, project, zone, vmName, ip, demandScaling: env.ACIS_DEMAND_SCALING === 'true' }
}

function proxyHeaders(source) {
  const headers = { ...source }
  for (const name of (source.connection || '').toLowerCase().split(',')) delete headers[name.trim()]
  for (const name of ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
    'transfer-encoding', 'upgrade', 'forwarded', 'x-forwarded-host', 'x-forwarded-for', 'x-forwarded-proto'])
    delete headers[name]
  return headers
}

function proxyStudio(config, connect) {
  return (req, res, next) => {
    // Pin the TCP destination while verifying Caddy's certificate for the public studio hostname.
    const upstream = connect({ hostname: config.ip, port: config.app.port || 443, servername: config.app.hostname,
      method: req.method, path: req.originalUrl, headers: { ...proxyHeaders(req.headers), host: config.app.host } })
    let handedOff = false
    function unavailable() {
      if (handedOff || res.destroyed) return
      handedOff = true
      next()
    }
    // Bound only connection setup. Running tests and other healthy controller requests can take longer.
    const timer = setTimeout(() => upstream.destroy(new Error('Studio connection timed out')), 2500)
    upstream.on('socket', socket => {
      if (!socket.connecting) clearTimeout(timer)
      else socket.once(socket.encrypted ? 'secureConnect' : 'connect', () => clearTimeout(timer))
    })
    upstream.once('close', () => clearTimeout(timer))
    res.once('close', () => upstream.destroy())
    upstream.on('error', unavailable)
    upstream.on('response', incoming => {
      if (res.destroyed) { incoming.destroy(); return }
      // Caddy may already be up while the controller is booting. Preserve application-level errors.
      if ([502, 503, 504].includes(incoming.statusCode) && !incoming.headers['content-type']?.includes('application/json')) {
        incoming.resume()
        unavailable()
        return
      }
      handedOff = true
      res.writeHead(incoming.statusCode, proxyHeaders(incoming.headers))
      incoming.on('error', () => res.destroy())
      res.once('close', () => incoming.destroy())
      incoming.pipe(res)
    })
    req.on('error', () => upstream.destroy())
    req.pipe(upstream)
  }
}

export function wakeApplication({ config, sessions, start, problems = [], dist = path.join(root, 'dist'), connect = https.request }) {
  const app = express()
  const problemIds = new Set(problems.map(p => p.id))
  if (config.demandScaling && !problemIds.size) throw new Error('Demand scaling requires a validated exercise catalog.')
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    if (req.get('host') !== config.app.host) return res.sendStatus(403)
    res.set('Referrer-Policy', 'same-origin').set('Content-Security-Policy', "frame-ancestors 'self'")
    next()
  })
  app.post('/api/wake', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (req.get('origin') !== config.app.origin || req.get('sec-fetch-site') === 'cross-site')
      return res.status(403).json({ error: 'Open the studio in its own browser tab.' })
    if (!req.is('application/json')) return res.status(415).json({ error: 'Send JSON.' })
    next()
  }, express.json({ limit: '20kb' }), async (req, res) => {
    const { user } = await sessions.verifyLogin(req.body?.idToken)
    if (req.body.browse === true) {
      if (!problemIds.size) return res.status(409).json({ error: 'Reload to sign in to the studio.' })
      return res.json({ problems, email: user.email })
    }
    // A history request or bookmark can wake the studio, but only an exercise selection counts toward a larger boot.
    const selection = req.body.problemId
    if (selection !== undefined && !problemIds.has(selection))
      return res.status(409).json({ error: 'The practice library has changed. Reload to choose an exercise.' })
    await start(selection ? user.uid : undefined)
    res.status(202).json({ starting: true })
  })
  app.all('/api/wake', (_req, res) => res.set('Allow', 'POST').sendStatus(405))
  // Content-hashed assets from the cold sign-in screen also work during a VM deployment.
  app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y' }))
  app.use(proxyStudio(config, connect))
  app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
  app.get('/api/session', (_req, res) => res.json({ hosted: true, firebase: config.firebase, user: null, offline: true,
    coldLibrary: problemIds.size > 0 }))
  app.post('/api/session', (_req, res) => res.status(202).json({ wakeRequired: true }))
  app.use('/api', (_req, res) => res.status(503).json({ error: 'The studio is offline.' }))
  app.use(express.static(dist, { cacheControl: false }))
  app.use((_req, res) => res.sendStatus(503))
  app.use((error, _req, res, _next) => res.status(error.status || 503)
    .json({ error: error.type === 'entity.parse.failed' ? 'Invalid JSON.' : error.status ? error.message : 'The studio could not start.' }))
  return app
}
