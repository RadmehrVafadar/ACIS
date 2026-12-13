import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { savedAttempts } from '../server/attempts.mjs'
import { HostedSessions, hostedConfig } from '../server/hosted.mjs'
import { listen } from '../server/http.mjs'
import { catalog } from '../server/packs.mjs'
import { wakeApplication } from '../server/wake.mjs'
import { studioMachine } from '../server/studio-machine.mjs'
import * as runtime from '../server/runtime.mjs'
import { testDatabase } from '../test/support/postgres.mjs'

export async function startHostedFixture(now = Date.now, { sleeping = false, coldLibrary = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acis-hosted-browser-'))
  const invites = path.join(dir, 'invites')
  fs.writeFileSync(invites, 'alice@example.test\nbob@example.test\n')
  const openssl = process.platform === 'win32'
    ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../bin/openssl.exe')
    : 'openssl'
  let database, tlsServer, originServer, gateway, host, wakeRequests = 0
  const transports = new Set()
  function track(socket) {
    transports.add(socket)
    socket.once('close', () => transports.delete(socket))
  }
  try {
    if (process.env.ACIS_TEST_DATABASE_URL) database = await testDatabase()
    execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=studio.acis.test', '-addext', 'subjectAltName=DNS:studio.acis.test,DNS:*.work.acis.test',
      '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: dir, stdio: 'pipe', windowsHide: true })
    const certificate = {
      cert: fs.readFileSync(path.join(dir, 'cert.pem')), key: fs.readFileSync(path.join(dir, 'key.pem')),
    }
    tlsServer = tls.createServer(certificate)
    tlsServer.on('connection', track)
    tlsServer.listen(0, '127.0.0.1')
    await once(tlsServer, 'listening')
    const origin = 'https://studio.acis.test:' + tlsServer.address().port
    const config = hostedConfig({ ACIS_APP_ORIGIN: origin, ACIS_WORKSPACE_DOMAIN: 'work.acis.test',
      ACIS_DATA_DIR: dir, ACIS_ALLOWED_EMAILS_FILE: invites, ACIS_FIREBASE_PROJECT_ID: 'acis-test',
      ACIS_FIREBASE_API_KEY: 'public-test-key', ACIS_DATABASE_URL: database?.url, ACIS_WORKER_ID: database && 'browser-studio' })
    const claims = uid => ({ uid, email: uid + '@example.test', email_verified: true,
      auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: 'google.com' } })
    const auth = {
      verifyIdToken: async uid => claims(uid), createSessionCookie: async uid => uid,
      verifySessionCookie: async uid => claims(uid),
    }
    const start = () => listen(0, new HostedSessions(config, auth), now)
    const connections = new Set()
    function toController(socket) {
      if (!host) { socket.destroy(); return }
      connections.add(socket)
      socket.once('close', () => connections.delete(socket))
      host.server.emit('connection', socket)
    }
    if (sleeping) {
      originServer = tls.createServer(certificate, toController).listen(0, '127.0.0.1')
      originServer.on('connection', track)
      await once(originServer, 'listening')
      let vmStatus = 'TERMINATED'
      const startVm = studioMachine({ project: 'acis-test', zone: 'us-central1-a', vmName: 'studio' }, async (_url, options) => {
        if (options.method !== 'POST') return Response.json({ id: '875', status: vmStatus, lastStopTimestamp: '2026-01-01T00:00:00Z' })
        wakeRequests++
        vmStatus = 'STAGING'
        return Response.json({ status: 'PENDING' })
      })
      gateway = http.createServer(wakeApplication({
        config: { ...config, ip: '127.0.0.1' }, sessions: new HostedSessions(config, auth),
        start: startVm, problems: coldLibrary ? catalog() : [],
        connect: options => https.request({ ...options, port: originServer.address().port, ca: certificate.cert }),
      }))
    } else host = await start()
    tlsServer.on('secureConnection', socket => {
      if (gateway && socket.servername === config.app.hostname) gateway.emit('connection', socket)
      else toController(socket)
    })
    async function stop() {
      const previous = host
      host = null
      for (const socket of connections) socket.destroy()
      await previous?.close()
    }
    return { origin, invites, get wakeRequests() { return wakeRequests }, get attempts() { return host.attempts }, async restart() {
      await stop()
      host = await start()
    }, async close() {
      for (const pending of host?.attempts.taskControllers.values() ?? []) pending.abort()
      // Close pooled and speculative TLS connections, including sockets without an HTTP request.
      for (const socket of transports) socket.destroy()
      try {
        await stop()
      } finally {
        try {
          for (const attempt of savedAttempts(path.join(dir, 'attempts'))) {
            if (attempt.status !== 'review' && attempt.status !== 'stopped') await runtime.dispose(attempt)
          }
        } finally {
          if (originServer) await new Promise(resolve => originServer.close(resolve))
          await new Promise(resolve => tlsServer.close(resolve))
          await database?.close()
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    } }
  } catch (error) {
    for (const socket of transports) socket.destroy()
    if (originServer?.listening) await new Promise(resolve => originServer.close(resolve))
    if (tlsServer?.listening) await new Promise(resolve => tlsServer.close(resolve))
    await host?.close()
    await database?.close()
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  }
}
