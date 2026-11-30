import express from 'express'
import { fault } from './files.mjs'
import { token, cookieValue, workspaceCookie } from './hosted.mjs'
import { proxyHttp, proxyWebSocket } from './workspace-proxy.mjs'

export class WorkspaceGateway {
  constructor(attempts, sessions) {
    this.attempts = attempts
    this.sessions = sessions
    this.config = sessions.config
    this.tickets = new Map()
    this.grants = new Map()
    this.connections = new Set()
    this.timer = setInterval(() => this.recheck(), 5000)
    this.timer.unref()
    this.router = express.Router()
    this.router.post('/__acis/connect', express.urlencoded({ extended: false, limit: '1kb' }),
      (req, res) => this.redeem(req, res))
    this.router.use(async (req, res) => {
      const { grant, target } = await this.authorize(req)
      if (this.closed || res.destroyed) { res.destroy(); return }
      this.track(grant, res)
      proxyHttp(req, res, target)
    })
  }

  origin(id, service) {
    const { app, workspaceDomain } = this.config
    return 'https://' + id + '-' + service + '.' + workspaceDomain + (app.port ? ':' + app.port : '')
  }

  view(a, tab, view) {
    const launch = service => '/api/attempts/' + a.id + '/workspaces/' + service + '/' + encodeURIComponent(tab)
    if (view.editorUrl) view.editorUrl = launch('editor')
    view.previews = view.previews.map(p => {
      const service = 'p' + p.port, url = new URL(p.url)
      return { ...p, url: this.origin(a.id, service) + url.pathname + url.search, launchUrl: launch(service) }
    })
    return view
  }

  target(a, grant) {
    if (a.status !== 'active' || a.deadline <= this.attempts.now() || !a.runtime || a.runtime.frozen ||
        a.editorTab !== grant.tab || a.runtime.key !== grant.key) throw fault('Reopen the workspace in the studio.', 403)
    const editor = grant.service === 'editor'
    const url = editor ? a.runtime.editorUrl : a.appStatus === 'running' &&
      a.runtime.previews.find(p => 'p' + p.port === grant.service)?.url
    if (!url) throw fault('Workspace service unavailable.', 404)
    const upstream = new URL(url)
    if (upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1' || !upstream.port || upstream.username || upstream.password)
      throw fault('Invalid workspace binding.', 503)
    return { upstream, prefix: editor ? upstream.pathname.replace(/\/$/, '') : '', origin: grant.origin,
      studio: this.config.app.origin, landing: (editor ? '/' : upstream.pathname) + upstream.search }
  }

  launch(req, res) {
    const { service, tab } = req.params, a = req.attempt
    const lease = this.attempts.leases.get(a.id)
    if (!lease || lease.pending || lease.tab !== tab || lease.expires <= this.attempts.now())
      throw fault('Reopen the workspace in the active studio tab.', 403)
    const grant = { session: req.sessionId, id: a.id, tab, service, key: a.runtime?.key,
      origin: this.origin(a.id, service) }
    this.target(a, grant)
    const ticket = token(), nonce = token()
    this.tickets.set(ticket, { grant, expires: Date.now() + 30000 })
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'origin',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'; base-uri 'none'; script-src 'nonce-" +
        nonce + "'; form-action " + grant.origin,
    }).type('html').send('<!doctype html><meta charset="utf-8"><title>Opening workspace</title>' +
      '<form method="post" action="' + grant.origin + '/__acis/connect"><input type="hidden" name="ticket" value="' +
      ticket + '"></form><script nonce="' + nonce + '">document.forms[0].submit()</script>')
  }

  async resolve(grant) {
    const user = await this.sessions.authenticate(grant.session)
    return this.target(await this.attempts.get(grant.id, user.uid), grant)
  }

  async redeem(req, res) {
    if (req.get('origin') !== this.config.app.origin) throw fault('Open the workspace from the studio.', 403)
    const ticket = req.body?.ticket
    const entry = this.tickets.get(ticket)
    if (!entry || entry.expires <= Date.now() || entry.grant.origin !== 'https://' + req.get('host'))
      throw fault('Workspace launch expired. Reopen it in the studio.', 403)
    this.tickets.delete(ticket)
    const target = await this.resolve(entry.grant)
    const handle = token(), expires = this.sessions.expiresAt(entry.grant.session)
    this.grants.set(handle, { ...entry.grant, expires })
    res.cookie(workspaceCookie, handle, { httpOnly: true, secure: true, sameSite: 'lax', path: '/',
      maxAge: Math.max(0, expires - Date.now()) })
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer')
    res.redirect(303, target.origin + target.landing)
  }

  async authorize(req, websocket = false) {
    const origin = 'https://' + req.headers.host
    const grant = this.grants.get(cookieValue(req.headers.cookie, workspaceCookie))
    if (!grant || grant.origin !== origin || grant.expires <= Date.now()) throw fault('Open this workspace from the studio.', 401)
    const source = req.headers.origin
    if ((websocket || !['GET', 'HEAD'].includes(req.method) || source) && source !== origin)
      throw fault('Workspace origin refused.', 403)
    if (!req.url.startsWith('/') || req.url.startsWith('//')) throw fault('Invalid workspace path.')
    return { grant, target: await this.resolve(grant) }
  }

  async upgrade(req, socket, head) {
    socket.on('error', () => socket.destroy())
    try {
      if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') throw fault('WebSocket required.', 400)
      const { grant, target } = await this.authorize(req, true)
      if (this.closed || socket.destroyed) { socket.destroy(); return }
      this.track(grant, socket)
      proxyWebSocket(req, socket, head, target)
    } catch (error) {
      socket.end('HTTP/1.1 ' + (error.status || 500) + ' Request refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    }
  }

  track(grant, stream) {
    const connection = { grant, stream }
    this.connections.add(connection)
    stream.once('close', () => this.connections.delete(connection))
  }

  recheck() {
    this.sessions.prune()
    for (const [id, entry] of this.tickets) if (entry.expires <= Date.now()) this.tickets.delete(id)
    for (const [id, grant] of this.grants)
      if (this.sessions.expiresAt(grant.session) <= Date.now()) this.grants.delete(id)
    for (const connection of this.connections) {
      if (connection.checking) continue
      connection.checking = true
      this.resolve(connection.grant).catch(() => connection.stream.destroy())
        .finally(() => { connection.checking = false })
    }
  }

  close() {
    this.closed = true
    clearInterval(this.timer)
    for (const connection of this.connections) connection.stream.destroy()
    this.tickets.clear()
    this.grants.clear()
  }
}
