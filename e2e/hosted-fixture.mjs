import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { Attempts } from '../server/attempts.mjs'
import { HostedSessions, hostedConfig } from '../server/hosted.mjs'
import { controllerServer } from '../server/http.mjs'
import * as runtime from '../server/runtime.mjs'

export async function startHostedFixture(now = Date.now) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acis-hosted-browser-'))
  const invites = path.join(dir, 'invites')
  fs.writeFileSync(invites, 'alice@example.test\nbob@example.test\n')
  const openssl = process.platform === 'win32'
    ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../bin/openssl.exe')
    : 'openssl'
  try {
    execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=studio.acis.test', '-addext', 'subjectAltName=DNS:studio.acis.test,DNS:*.work.acis.test',
      '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: dir, stdio: 'pipe', windowsHide: true })
    const tlsServer = tls.createServer({
      cert: fs.readFileSync(path.join(dir, 'cert.pem')), key: fs.readFileSync(path.join(dir, 'key.pem')),
    })
    tlsServer.listen(0, '127.0.0.1')
    await once(tlsServer, 'listening')
    const origin = 'https://studio.acis.test:' + tlsServer.address().port
    const config = hostedConfig({ ACIS_APP_ORIGIN: origin, ACIS_WORKSPACE_DOMAIN: 'work.acis.test',
      ACIS_DATA_DIR: dir, ACIS_ALLOWED_EMAILS_FILE: invites, ACIS_FIREBASE_PROJECT_ID: 'acis-test',
      ACIS_FIREBASE_API_KEY: 'public-test-key' })
    const claims = uid => ({ uid, email: uid + '@example.test', email_verified: true,
      auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: 'google.com' } })
    const sessions = new HostedSessions(config, {
      verifyIdToken: async uid => claims(uid), createSessionCookie: async uid => uid,
      verifySessionCookie: async uid => claims(uid),
    })
    const attempts = new Attempts(runtime, { now, hosted: true, maxWorkbenches: 2, dir: path.join(dir, 'attempts') })
    const controller = controllerServer(attempts, sessions)
    const connections = new Set()
    // The TLS edge passes raw HTTP and WebSocket traffic to the production controller.
    tlsServer.on('secureConnection', socket => {
      connections.add(socket)
      socket.once('close', () => connections.delete(socket))
      controller.emit('connection', socket)
    })
    const timer = setInterval(() => attempts.tick(), 500)
    return { origin, invites, attempts, close: async () => {
      clearInterval(timer)
      controller.emit('shutdown-workspaces')
      for (const socket of connections) socket.destroy()
      await new Promise(resolve => tlsServer.close(resolve))
      for (const pending of attempts.taskControllers.values()) pending.abort()
      await Promise.allSettled([...attempts.tasks.values(), ...attempts.finalizers.values()])
      for (const attempt of attempts.items.values()) {
        await attempts.stopTests(attempt)
        await runtime.dispose(attempt)
      }
      fs.rmSync(dir, { recursive: true, force: true })
    } }
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  }
}
