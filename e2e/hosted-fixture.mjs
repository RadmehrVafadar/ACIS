import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { savedAttempts } from '../server/attempts.mjs'
import { HostedSessions, hostedConfig } from '../server/hosted.mjs'
import { listen } from '../server/http.mjs'
import * as runtime from '../server/runtime.mjs'
import { testDatabase } from '../test/support/postgres.mjs'

export async function startHostedFixture(now = Date.now) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acis-hosted-browser-'))
  const invites = path.join(dir, 'invites')
  fs.writeFileSync(invites, 'alice@example.test\nbob@example.test\n')
  const openssl = process.platform === 'win32'
    ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../bin/openssl.exe')
    : 'openssl'
  let database, tlsServer, host
  try {
    if (process.env.ACIS_TEST_DATABASE_URL) database = await testDatabase()
    execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=studio.acis.test', '-addext', 'subjectAltName=DNS:studio.acis.test,DNS:*.work.acis.test',
      '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: dir, stdio: 'pipe', windowsHide: true })
    tlsServer = tls.createServer({
      cert: fs.readFileSync(path.join(dir, 'cert.pem')), key: fs.readFileSync(path.join(dir, 'key.pem')),
    })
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
    host = await start()
    const connections = new Set()
    // The TLS edge passes raw HTTP and WebSocket traffic to the production controller.
    tlsServer.on('secureConnection', socket => {
      if (!host) { socket.destroy(); return }
      connections.add(socket)
      socket.once('close', () => connections.delete(socket))
      host.server.emit('connection', socket)
    })
    async function stop() {
      const previous = host
      host = null
      for (const socket of connections) socket.destroy()
      await previous?.close()
    }
    return { origin, invites, get attempts() { return host.attempts }, async restart() {
      await stop()
      host = await start()
    }, async close() {
      for (const pending of host?.attempts.taskControllers.values() ?? []) pending.abort()
      try {
        await stop()
      } finally {
        try {
          for (const attempt of savedAttempts(path.join(dir, 'attempts'))) {
            if (attempt.status !== 'review' && attempt.status !== 'stopped') await runtime.dispose(attempt)
          }
        } finally {
          await new Promise(resolve => tlsServer.close(resolve))
          await database?.close()
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    } }
  } catch (error) {
    if (tlsServer?.listening) await new Promise(resolve => tlsServer.close(resolve))
    await host?.close()
    await database?.close()
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  }
}
