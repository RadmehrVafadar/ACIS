import http from 'node:http'
import { siteCookie, workspaceCookie } from './hosted.mjs'

const reserved = new Set([siteCookie.toLowerCase(), workspaceCookie.toLowerCase()])
const isReserved = pair => reserved.has(pair.split('=', 1)[0].trim().toLowerCase())
function endToEnd(headers) {
  const copy = { ...headers }
  for (const name of (headers.connection || '').toLowerCase().split(',')) delete copy[name.trim()]
  for (const name of ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te',
    'trailer', 'transfer-encoding', 'upgrade', 'forwarded', 'referer']) delete copy[name]
  for (const name of Object.keys(copy))
    if (/^(x-forwarded-|x-acis-|access-control-)/.test(name)) delete copy[name]
  return copy
}

function upstreamRequest(req, target, upgrade = false) {
  const headers = endToEnd(req.headers)
  headers.host = target.upstream.host
  if (headers.origin) headers.origin = target.upstream.origin
  delete headers.authorization
  delete headers.cookie
  // The preview can use its own application cookies. Studio and gateway credentials stop here.
  const cookies = req.headers.cookie?.split(';').map(s => s.trim()).filter(s => s && !isReserved(s))
  if (cookies?.length) headers.cookie = cookies.join('; ')
  if (upgrade) Object.assign(headers, { connection: 'Upgrade', upgrade: 'websocket' })
  return http.request({ hostname: target.upstream.hostname, port: target.upstream.port,
    path: target.prefix + req.url, method: req.method, headers })
}

function responseHeaders(incoming, target) {
  const headers = endToEnd(incoming.headers)
  delete headers['clear-site-data']
  delete headers['set-cookie']
  const cookies = incoming.headers['set-cookie']?.filter(s => !isReserved(s))
    .map(s => s.replace(/;\s*Domain=[^;]*/gi, ''))
  if (cookies?.length) headers['set-cookie'] = cookies
  if (headers.location) {
    try {
      const url = new URL(headers.location, target.upstream.origin + target.prefix + '/')
      if (url.origin === target.upstream.origin && /^(?:\/|https?:)/i.test(headers.location)) {
        const path = target.prefix && url.pathname.startsWith(target.prefix + '/')
          ? url.pathname.slice(target.prefix.length) : url.pathname
        headers.location = target.origin + path + url.search + url.hash
      }
    } catch { delete headers.location }
  }
  delete headers['x-frame-options']
  const directives = String(headers['content-security-policy'] || '').split(';')
    .map(s => s.trim()).filter(s => s && !/^frame-ancestors(?:\s|$)/i.test(s))
  headers['content-security-policy'] = [...directives, "frame-ancestors 'self' " + target.studio].join('; ')
  headers['referrer-policy'] = 'same-origin'
  headers['cross-origin-resource-policy'] = 'same-origin'
  headers['cache-control'] = 'private, no-store'
  return headers
}

export function proxyHttp(req, res, target) {
  const proxy = upstreamRequest(req, target)
  proxy.on('response', incoming => {
    if (res.destroyed) { incoming.destroy(); return }
    res.writeHead(incoming.statusCode, responseHeaders(incoming, target))
    incoming.on('error', () => res.destroy())
    incoming.pipe(res)
    res.once('close', () => incoming.destroy())
  })
  proxy.on('error', () => {
    if (res.headersSent) res.destroy()
    else res.status(502).send('The workspace service is unavailable.')
  })
  res.once('close', () => proxy.destroy())
  req.on('error', () => proxy.destroy())
  req.pipe(proxy)
}

export function proxyWebSocket(req, socket, head, target) {
  const proxy = upstreamRequest(req, target, true)
  socket.once('close', () => proxy.destroy())
  proxy.on('error', () => socket.destroy())
  proxy.on('response', res => { res.destroy(); socket.destroy() })
  proxy.on('upgrade', (res, upstream, upstreamHead) => {
    // Forward only the protocol handshake. A workspace cannot set browser credentials on upgrade.
    const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade']
    for (const header of ['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions'])
      if (res.headers[header]) lines.push(header + ': ' + res.headers[header])
    socket.write(lines.join('\r\n') + '\r\n\r\n')
    if (upstreamHead.length) socket.write(upstreamHead)
    if (head.length) upstream.write(head)
    upstream.on('error', () => socket.destroy())
    upstream.once('close', () => socket.destroy())
    socket.once('close', () => upstream.destroy())
    upstream.pipe(socket).pipe(upstream)
  })
  proxy.end()
}
