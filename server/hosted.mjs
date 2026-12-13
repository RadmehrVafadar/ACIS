import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fault } from './files.mjs'
import { googleRequest } from './google-cloud.mjs'

const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/
const lifetime = 8 * 60 * 60 * 1000
const invalidCredentials = new Set([
  'auth/argument-error', 'auth/invalid-argument', 'auth/invalid-id-token', 'auth/id-token-expired',
  'auth/id-token-revoked', 'auth/invalid-session-cookie', 'auth/session-cookie-expired',
  'auth/session-cookie-revoked', 'auth/user-disabled', 'auth/user-not-found',
])
export const siteCookie = '__Host-acis-session'
export const workspaceCookie = '__Host-acis-workspace'
export const token = () => randomBytes(32).toString('base64url')

function firebaseError(err) {
  if (invalidCredentials.has(err.code))
    return fault('Your Google session could not be verified. Sign in again.', 401)
  return fault('Firebase Authentication is unavailable. Try again later.', 503)
}

export function cookieValue(header, name) {
  return header?.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1)
}

export function identityConfig(env) {
  const app = new URL(env.ACIS_APP_ORIGIN || 'about:blank')
  if (app.protocol !== 'https:' || !domain.test(app.hostname) || app.origin !== env.ACIS_APP_ORIGIN)
    throw new Error('Set ACIS_APP_ORIGIN to the canonical HTTPS studio origin.')
  const publicSignup = env.ACIS_PUBLIC_SIGNUP === 'true'
  const inviteSecret = env.ACIS_INVITES_SECRET
  if (inviteSecret && !/^projects\/[a-z0-9-]+\/secrets\/[a-zA-Z0-9_-]+$/.test(inviteSecret))
    throw new Error('Set ACIS_INVITES_SECRET to projects/PROJECT/secrets/NAME.')
  if (!publicSignup && !inviteSecret && !path.isAbsolute(env.ACIS_ALLOWED_EMAILS_FILE || ''))
    throw new Error('Set ACIS_ALLOWED_EMAILS_FILE to an absolute path or configure ACIS_INVITES_SECRET.')
  const projectId = env.ACIS_FIREBASE_PROJECT_ID
  if (!projectId || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) || !env.ACIS_FIREBASE_API_KEY)
    throw new Error('Set the Firebase project ID and public web API key.')
  if (env.FIREBASE_AUTH_EMULATOR_HOST)
    throw new Error('Hosted authentication requires the production Firebase verifier.')
  return { app, publicSignup, invites: env.ACIS_ALLOWED_EMAILS_FILE, inviteSecret,
    firebase: { projectId, apiKey: env.ACIS_FIREBASE_API_KEY, authDomain: projectId + '.firebaseapp.com' } }
}

export function hostedConfig(env = process.env) {
  const identity = identityConfig(env)
  const workspaceDomain = env.ACIS_WORKSPACE_DOMAIN || ''
  const parent = name => name.slice(name.indexOf('.') + 1)
  if (!domain.test(workspaceDomain) || workspaceDomain === identity.app.hostname ||
      parent(workspaceDomain) !== parent(identity.app.hostname) || !parent(workspaceDomain).includes('.'))
    throw new Error('ACIS_WORKSPACE_DOMAIN and the studio must be distinct sibling DNS names on your site.')
  if (!path.isAbsolute(env.ACIS_DATA_DIR || '')) throw new Error('Set ACIS_DATA_DIR to an absolute persistent path.')
  const largeHost = env.ACIS_DEMAND_SCALING === 'true' && os.availableParallelism() >= 8 && os.totalmem() >= 30 * 1024 ** 3
  const maxWorkbenches = Number(env.ACIS_MAX_WORKBENCHES ?? (largeHost ? 8 : 2))
  if (!Number.isSafeInteger(maxWorkbenches) || maxWorkbenches < 1)
    throw new Error('ACIS_MAX_WORKBENCHES must be a positive integer.')
  return { ...identity, workspaceDomain, maxWorkbenches,
    dataDir: env.ACIS_DATA_DIR, databaseUrl: env.ACIS_DATABASE_URL, workerId: env.ACIS_WORKER_ID }
}

export async function firebaseSessions(config = hostedConfig()) {
  if (!config.publicSignup && !config.inviteSecret) await fs.access(config.invites)
  const { initializeApp, applicationDefault } = await import('firebase-admin/app')
  const { getAuth } = await import('firebase-admin/auth')
  const app = initializeApp({ projectId: config.firebase.projectId, credential: applicationDefault() })
  return new HostedSessions(config, getAuth(app))
}

export class HostedSessions {
  constructor(config, auth) {
    this.config = config
    this.auth = auth
    this.sessions = new Map()
  }

  async invitations(fresh) {
    if (!this.config.inviteSecret) return fs.readFile(this.config.invites, 'utf8')
    // Share reads across editor requests. Every login and wake reads the current secret version.
    if (!fresh && this.inviteCache?.until > Date.now()) return this.inviteCache.value
    const url = 'https://secretmanager.googleapis.com/v1/' + this.config.inviteSecret + '/versions/latest:access'
    const value = googleRequest(url, { signal: AbortSignal.timeout(5000) }).then(async response => {
      if (!response.ok) throw new Error('Invite secret unavailable')
      const { payload } = await response.json()
      return Buffer.from(payload.data, 'base64').toString('utf8')
    })
    this.inviteCache = { value, until: Date.now() + 5000 }
    return value
  }

  async approved(claims, fresh = false) {
    if (typeof claims.uid !== 'string' || !claims.uid || claims.email_verified !== true || typeof claims.email !== 'string' ||
        claims.firebase?.sign_in_provider !== 'google.com') throw fault('Use a verified Google account.', 403)
    const email = claims.email.trim().toLowerCase()
    if (!email) throw fault('Use a verified Google account.', 403)
    if (this.config.publicSignup) return { uid: claims.uid, email }
    const invites = await this.invitations(fresh)
      .catch(() => { throw fault('The invite list is unavailable. Try again later.', 503) })
    if (!invites.split(/\r?\n/).some(line => line.trim().toLowerCase() === email))
      throw fault('This Google account is not on the studio invite list.', 403)
    return { uid: claims.uid, email }
  }

  async verifyLogin(idToken) {
    if (typeof idToken !== 'string' || !idToken || idToken.length > 16000) throw fault('Sign in with Google.', 401)
    const claims = await this.auth.verifyIdToken(idToken, true)
      .catch(err => { throw firebaseError(err) })
    const age = Date.now() / 1000 - claims.auth_time
    if (!Number.isFinite(age) || age < -60 || age > 300) throw fault('Sign in with Google again.', 401)
    return { claims, user: await this.approved(claims, true) }
  }

  async open(idToken) {
    const { claims, user } = await this.verifyLogin(idToken)
    const firebaseCookie = await this.auth.createSessionCookie(idToken, { expiresIn: lifetime })
      .catch(err => { throw firebaseError(err) })
    const id = token()
    this.sessions.set(id, { claims, firebaseCookie, expires: Date.now() + lifetime, checked: Date.now() })
    return { id, user, maxAge: lifetime }
  }

  async authenticate(id) {
    const session = this.sessions.get(id)
    if (!session || session.expires <= Date.now()) throw fault('Sign in to open the studio.', 401)
    // Coalesce the Firebase account check when the editor requests many assets at once.
    if (Date.now() - session.checked >= 60000) {
      session.check ??= this.auth.verifySessionCookie(session.firebaseCookie, true).then(claims => {
        session.claims = claims
        session.checked = Date.now()
      }).catch(err => {
        const failure = firebaseError(err)
        if (failure.status === 401) this.close(id)
        throw failure
      }).finally(() => { delete session.check })
      await session.check
    }
    const user = await this.approved(session.claims)
    if (!this.sessions.has(id)) throw fault('Your session ended. Sign in again.', 401)
    return user
  }

  close(id) {
    this.sessions.delete(id)
  }

  expiresAt(id) {
    return this.sessions.get(id)?.expires ?? 0
  }

  prune() {
    for (const [id, session] of this.sessions) if (session.expires <= Date.now()) this.close(id)
  }
}
