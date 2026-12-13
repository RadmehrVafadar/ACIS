import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import {
  data,
  mkdir,
  writeJson,
  copySource,
  copyWorkspace,
  fault,
  changes,
  protectedChanges,
  fingerprint,
  sourceFiles,
} from './files.mjs'
import { loadPack, loadPublishedPack, materializeGold, patchVariant, variantFor } from './packs.mjs'
import { answer } from './coach.mjs'
import { createVertexCoach } from './vertex.mjs'

const elapsed = (a, now) => a.deadline && a.deadline <= now
const unstartedTimeoutMs = 15 * 60_000
const cleanupRetryMs = 60_000
const ungraded = (reason) => reason === 'stopped' || reason === 'unstarted'
const occupied = a => a.status !== 'review' && a.status !== 'stopped'
export function studioFull() {
  return Object.assign(fault('All workbenches are in use. Try again when a workspace is free.', 503), { retryAfter: 10 })
}
const titleLog = (text) =>
  stripVTControlCharacters(String(text))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((x) => x.slice(0, 3000))

function previewTabs(attempt) {
  const previews = attempt.runtime?.previews || []
  // Saved publishing attempts retain the old API-first port list in their contract.
  if (
    (attempt.problemId === 'blog-django' || attempt.problemId === 'blog-node') &&
    previews.length === 2 && previews[0].port === 8080 && previews[1].port === 8000
  ) {
    return [previews[1], previews[0]]
  }
  return previews
}

export function attemptSummary({ id, problemId, title, status, seed, deadline, createdAt, completionReason }) {
  return { id, problemId, title, status, seed, deadline, createdAt, completionReason }
}

export function* savedAttempts(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name, 'state.json')
    if (entry.isDirectory() && fs.existsSync(file)) {
      const attempt = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (entry.name !== attempt.id) throw new Error('Attempt directory does not match its saved ID: ' + entry.name)
      yield attempt
    }
  }
}

export class Attempts {
  constructor(runtime, options = {}) {
    this.runtime = runtime
    this.dir = options.dir || path.join(data, 'attempts')
    this.hosted = options.hosted === true
    this.vertex = this.hosted ? createVertexCoach() : undefined
    this.maxWorkbenches = options.maxWorkbenches ?? 2
    if (this.hosted && (!Number.isSafeInteger(this.maxWorkbenches) || this.maxWorkbenches < 1))
      throw new Error('Hosted workspace capacity must be a positive integer.')
    this.now = options.now || Date.now
    this.answer = options.answer || answer
    this.items = new Map()
    this.leases = new Map()
    this.tasks = new Map()
    this.taskControllers = new Map()
    this.graders = new Map()
    this.finalizers = new Map()
    this.requests = new Map()
    mkdir(this.dir)
    for (const a of options.records ?? savedAttempts(this.dir)) {
      if ((a.ownerUid != null) !== this.hosted) continue
      this.items.set(a.id, a)
      // Older ready workspaces have only their creation time to anchor the reservation.
      if (this.hosted && a.status === 'ready') a.beginBy ??= a.createdAt + unstartedTimeoutMs
      if (a.testStatus === 'running') a.testStatus = 'idle'
      if (a.appStatus === 'starting') a.appStatus = 'stopped'
      if (a.status === 'preparing') {
        a.status = 'error'
        a.error = 'Setup was interrupted. Retry to reconnect this attempt.'
      }
    }
  }

  owner(ownerUid) {
    if (!this.hosted) return null
    if (typeof ownerUid !== 'string' || !ownerUid) throw fault('Sign in to access your attempts.', 401)
    return ownerUid
  }
  get(id, ownerUid) {
    const owner = this.owner(ownerUid)
    const a = this.items.get(id)
    if (!a || (a.ownerUid ?? null) !== owner) throw fault('Attempt not found.', 404)
    return a
  }
  folder(a) {
    return path.join(this.dir, a.id)
  }
  contract(a) {
    const file = path.join(this.folder(a), 'contract.json')
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
    const pack = loadPack(a.problemId)
    return {
      ...pack,
      debrief: fs
        .readFileSync(path.join(pack.dir, 'instructor', 'variants', a.variant + '.md'), 'utf8')
        .trim(),
    }
  }
  persist(a) {
    writeJson(path.join(this.folder(a), 'state.json'), a)
  }
  log(a, line) {
    a.logs = [...a.logs, ...titleLog(line)].slice(-140)
  }
  list(ownerUid) {
    const owner = this.owner(ownerUid)
    return Array.from(this.items.values())
      .filter((a) => (a.ownerUid ?? null) === owner)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(attemptSummary)
  }
  availableWorkbenches() {
    let free = this.maxWorkbenches
    for (const a of this.items.values()) if (occupied(a)) free--
    return Math.max(0, free)
  }
  lease(a, tab, { editor = true } = {}) {
    if (typeof tab !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(tab))
      throw fault('Open this session in the practice browser.', 400)
    const previous = this.leases.get(a.id)
    if (previous && previous.tab !== tab && (previous.pending || previous.expires > this.now()))
      throw fault('This interview is open in another tab. Close it to continue here.', 409)
    if (previous?.pending) return previous.pending
    const lease = { tab, expires: this.now() + 15000 }
    this.leases.set(a.id, lease)
    if (!editor || !a.runtime?.editorUrl || !['ready', 'active'].includes(a.status) || a.editorTab === tab) return
    if (!a.editorTab && !a.deadline) {
      a.editorTab = tab
      this.persist(a)
      return
    }
    a.editorTab = null
    this.persist(a)
    lease.pending = (async () => {
      try {
        await this.runtime.rotateEditor(a)
        a.editorTab = tab
        lease.expires = this.now() + 15000
        this.persist(a)
      } catch (error) {
        this.leases.delete(a.id)
        throw error
      } finally {
        delete lease.pending
      }
    })()
    return lease.pending
  }
  active(a) {
    if (a.status !== 'active' || elapsed(a, this.now()))
      throw fault('This action needs an active interview.', 409)
  }
  idle(a) {
    if (this.tasks.has(a.id)) throw fault('Wait for the current workspace operation to finish.', 409)
  }
  background(a, fn) {
    const controller = new AbortController()
    const job = Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted()
        return fn(controller.signal)
      })
      .catch((error) => {
        if (controller.signal.aborted) return
        a.error = error.message
        this.log(a, error.message)
        if (a.status === 'preparing') a.status = 'error'
        else if (a.appStatus === 'starting') a.appStatus = 'error'
      })
      .finally(() => {
        this.taskControllers.delete(a.id)
        this.tasks.delete(a.id)
        this.persist(a)
      })
    this.taskControllers.set(a.id, controller)
    this.tasks.set(a.id, job)
    this.persist(a)
    return job
  }

  create({ problemId = 'blog-django', seed } = {}, ownerUid) {
    const owner = this.owner(ownerUid)
    if (this.hosted) {
      if (this.items.values().some(a => a.ownerUid === owner && occupied(a)))
        throw fault('You already have an unfinished attempt. Open it from Recent attempts.', 409)
      if (!this.availableWorkbenches()) throw studioFull()
    }
    const nextSeed = seed ?? this.list(owner).filter((a) => a.problemId === problemId).length
    const pack = loadPublishedPack(problemId)
    const attempt = this.newAttempt(pack, nextSeed, owner)
    this.writeStarter(attempt, pack)
    this.items.set(attempt.id, attempt)
    this.prepare(attempt, pack)
    return attempt
  }

  newAttempt(pack, seed, owner) {
    seed = String(seed)
    if (!/^[a-zA-Z0-9._-]{1,64}$/.test(seed))
      throw fault('Use a seed of 1 to 64 letters, digits, dots, underscores, or hyphens.')
    const id = randomUUID(), folder = path.join(this.dir, id)
    const starter = path.join(folder, 'starter'),
      workspace = path.join(folder, 'workspace')
    const variant = variantFor(pack, seed)
    return {
      id,
      ownerUid: owner ?? undefined,
      problemId: pack.id,
      title: pack.title,
      description: pack.description,
      runtimeType: pack.runtime,
      seed,
      variant: variant.id,
      prompt: pack.prompt,
      images: pack.sharedBlog
        ? ['feed', 'create-form', 'expected-success'].map((x) => '/task-images/task-' + x + '.png')
        : [],
      durationMinutes: pack.durationMinutes,
      createdAt: this.now(),
      deadline: null,
      status: 'preparing',
      starter,
      workspace,
      runtime: null,
      appStatus: 'stopped',
      testStatus: 'idle',
      grade: null,
      chats: [],
      logs: [],
    }
  }

  writeStarter(a, pack) {
    const variant = pack.variants.find(entry => entry.id === a.variant)
    materializeGold(pack, a.starter)
    patchVariant(pack, variant, a.starter)
    copyWorkspace(a.starter, a.workspace)
    // An author can edit or remove the problem pack while an interview is running.
    const debrief = fs.readFileSync(path.join(pack.dir, 'instructor', 'variants', a.variant + '.md'), 'utf8').trim()
    writeJson(path.join(this.folder(a), 'contract.json'), { ...pack, dir: undefined, project: undefined, debrief })
  }

  prepare(a, pack = this.contract(a)) {
    this.idle(a)
    a.status = 'preparing'
    a.error = null
    return this.background(a, async (signal) => {
      a.runtime = await this.runtime.prepare(a, pack, { onLog: (line) => this.log(a, line), signal })
      const now = this.now()
      if (a.status !== 'preparing' || this.#releaseIfUnstarted(a, now)) return
      a.status = a.deadline ? 'active' : 'ready'
      if (this.hosted && a.status === 'ready') a.beginBy ??= now + unstartedTimeoutMs
    })
  }

  #releaseIfUnstarted(a, now) {
    if (!this.hosted || a.deadline || a.completionReason || !['preparing', 'ready', 'error'].includes(a.status))
      return false
    if (now < (a.beginBy ?? a.createdAt + unstartedTimeoutMs)) return false
    this.finish(a, 'unstarted')
    return true
  }

  begin(a) {
    if (a.status === 'active') return
    const now = this.now()
    if (this.#releaseIfUnstarted(a, now) || a.completionReason === 'unstarted')
      throw fault('The workspace reservation expired. Prepare a new attempt from the library.', 409)
    if (a.status !== 'ready') throw fault('The workspace must be ready before starting.', 409)
    a.deadline = now + a.durationMinutes * 60000
    a.status = 'active'
    this.persist(a)
  }

  view(a, tab) {
    const lease = this.leases.get(a.id)
    const own = lease && !lease.pending && lease.expires > this.now() && lease.tab === tab && a.editorTab === tab
    let grade = a.grade
    if (grade && a.status === 'active' && !grade.stale && grade.revision && fs.existsSync(a.workspace)) {
      if (fingerprint(a.workspace) !== grade.revision) {
        grade.stale = true
        this.persist(a)
      }
    }
    if (grade)
      grade = { cases: grade.cases, output: grade.output, integrity: grade.integrity, stale: grade.stale }
    const {
      id,
      problemId,
      title,
      description,
      seed,
      status,
      error,
      deadline,
      durationMinutes,
      createdAt,
      prompt,
      images,
      logs,
      appStatus,
      testStatus,
      chats,
      completionReason,
    } = a
    return {
      id,
      problemId,
      title,
      description,
      runtime: a.runtimeType,
      seed,
      status,
      error,
      deadline,
      beginBy: status === 'ready' ? a.beginBy : undefined,
      durationMinutes,
      createdAt,
      prompt,
      images,
      logs,
      editorUrl: own && status === 'active' ? a.runtime?.editorUrl : null,
      previews: own && status === 'active' && (appStatus === 'starting' || appStatus === 'running') ? previewTabs(a) : [],
      appStatus,
      testStatus,
      grade,
      chats,
      completionReason,
      elapsedSeconds: a.elapsedSeconds,
      review: status === 'review' || status === 'stopped' ? a.review : undefined,
    }
  }

  async save(a) {
    this.active(a)
    await this.runtime.saveEditors(a)
    this.persist(a)
  }

  run(a) {
    this.active(a)
    this.idle(a)
    a.appStatus = 'starting'
    a.error = null
    this.background(a, async (signal) => {
      await this.runtime.startApp(a, this.contract(a), (line) => this.log(a, line), signal)
      signal.throwIfAborted()
      a.appStatus = 'running'
    })
  }

  async evaluate(a, pack, snapshot, signal) {
    const revision = fingerprint(snapshot)
    const integrity = protectedChanges(a.starter, snapshot, pack.protected)
    if (integrity.length)
      return {
        cases: [],
        output: 'No tests ran. Protected files changed: ' + integrity.join(', '),
        integrity,
        revision,
        stale: false,
      }
    const result = await this.runtime.grade(
      { ...a, workspace: snapshot },
      pack,
      (line) => this.log(a, line),
      signal,
    )
    return { ...result, revision, integrity, stale: false }
  }

  test(a) {
    this.active(a)
    this.idle(a)
    if (this.graders.has(a.id)) throw fault('A test run is already in progress.', 409)
    const controller = new AbortController(),
      pack = this.contract(a)
    a.testStatus = 'running'
    a.error = null
    const snapshot = path.join(this.folder(a), 'runs', randomUUID())
    const job = (async () => {
      await this.runtime.saveEditors(a)
      controller.signal.throwIfAborted()
      copyWorkspace(a.workspace, snapshot)
      try {
        const grade = await this.evaluate(a, pack, snapshot, controller.signal)
        controller.signal.throwIfAborted()
        a.grade = grade
        a.testStatus = 'done'
      } finally {
        fs.rmSync(snapshot, { recursive: true, force: true })
      }
    })()
      .catch((error) => {
        if (controller.signal.aborted) {
          a.testStatus = 'idle'
          this.log(a, 'Tests stopped.')
        } else {
          a.testStatus = 'error'
          a.error = error.message
          this.log(a, error.message)
        }
      })
      .finally(() => {
        this.graders.delete(a.id)
        this.persist(a)
      })
    this.graders.set(a.id, { controller, job })
    this.persist(a)
  }

  async stopTests(a) {
    const running = this.graders.get(a.id)
    if (running) {
      running.controller.abort()
      await running.job
    }
  }

  resetData(a) {
    this.active(a)
    this.idle(a)
    return this.background(a, (signal) =>
      this.runtime.resetData(a, this.contract(a), (line) => this.log(a, line), signal),
    )
  }
  reset(a) {
    this.active(a)
    this.idle(a)
    a.status = 'preparing'
    this.background(a, async (signal) => {
      await this.stopTests(a)
      signal.throwIfAborted()
      await this.runtime.pauseEditor(a)
      signal.throwIfAborted()
      await this.runtime.dispose(a)
      signal.throwIfAborted()
      const archive = path.join(this.folder(a), 'archives', randomUUID())
      mkdir(path.dirname(archive))
      fs.renameSync(a.workspace, archive)
      copyWorkspace(a.starter, a.workspace)
      a.grade = null
      a.testStatus = 'idle'
      a.appStatus = 'stopped'
      a.error = null
      a.runtime = await this.runtime.prepare(a, this.contract(a), { onLog: (line) => this.log(a, line), signal })
      if (a.status === 'preparing') a.status = 'active'
    })
  }

  finish(a, reason) {
    const stopping = ungraded(reason)
    if (a.completionReason && stopping !== ungraded(a.completionReason))
      throw fault('This attempt has already ended.', 409)
    if (this.finalizers.has(a.id)) return this.finalizers.get(a.id)
    if (a.status === 'review' || a.status === 'stopped') return Promise.resolve()
    if (!a.deadline && !stopping) throw fault('Begin the interview before submitting.', 409)
    a.elapsedSeconds ??= a.deadline
      ? Math.max(0, a.durationMinutes * 60 - Math.floor(Math.max(0, a.deadline - this.now()) / 1000))
      : 0
    if (stopping) a.deadline = null
    a.status = stopping ? 'stopping' : 'finalizing'
    a.completionReason ||= reason
    a.error = null
    this.persist(a)
    const job = (async () => {
      this.requests.get(a.id)?.abort()
      this.taskControllers.get(a.id)?.abort()
      // Hosted editor access starts at Begin. Expired reservations have no learner edits to snapshot.
      const unstarted = a.completionReason === 'unstarted'
      // Capture saved files at submission, before Docker or an in-flight workspace task can delay it.
      if (!unstarted && !a.finalSnapshot) {
        const snapshot = path.join(this.folder(a), 'final-' + randomUUID())
        copySource(a.workspace, snapshot)
        a.finalSnapshot = snapshot
        this.persist(a)
      }
      await Promise.all([this.stopTests(a), this.tasks.get(a.id)])
      if (stopping && !a.review) {
        a.grade = null
        a.testStatus = 'idle'
        a.review = { diff: unstarted ? '' : changes(a.starter, a.finalSnapshot) }
      } else if (!a.review) {
        await this.runtime.pauseEditor(a, { save: false })
        const pack = this.contract(a)
        // Test commands may write files. Keep the submitted source intact for review and retries.
        const gradingCopy = path.join(this.folder(a), 'runs', randomUUID())
        copyWorkspace(a.finalSnapshot, gradingCopy)
        try {
          a.grade = await this.evaluate(a, pack, gradingCopy, AbortSignal.timeout(600000))
        } finally {
          fs.rmSync(gradingCopy, { recursive: true, force: true })
        }
        a.review = { diff: changes(a.starter, a.finalSnapshot), debrief: pack.debrief }
        a.testStatus = 'done'
      }
      a.appStatus = 'stopped'
      a.finishedAt ??= this.now()
      this.persist(a)
      await this.runtime.dispose(a)
      delete a.cleanupRetryAt
      a.status = stopping ? 'stopped' : 'review'
    })()
      .catch((error) => {
        a.error = error.message
        a.status = 'error'
        if (a.completionReason === 'unstarted') a.cleanupRetryAt = this.now() + cleanupRetryMs
        this.log(a, error.message)
      })
      .finally(() => {
        this.finalizers.delete(a.id)
        this.persist(a)
      })
    this.finalizers.set(a.id, job)
    return job
  }

  tick() {
    const now = this.now()
    for (const a of this.items.values()) {
      const retryCleanup = a.status === 'error' && a.completionReason === 'unstarted' && a.cleanupRetryAt <= now
      if (a.status === 'finalizing' || a.status === 'stopping' || retryCleanup)
        this.finish(a, a.completionReason || 'expired')
      else if (['active', 'preparing', 'error'].includes(a.status) && !a.completionReason && elapsed(a, now))
        this.finish(a, 'expired')
      else this.#releaseIfUnstarted(a, now)
    }
  }
  retry(a) {
    if (a.status !== 'error') throw fault('There is no failed setup or final grade to retry.', 409)
    if (a.completionReason) this.finish(a, a.completionReason)
    else this.prepare(a)
  }
  files(a) {
    this.active(a)
    return sourceFiles(a.workspace)
  }

  reserveCoachRequest(ownerUid) {
    const file = path.join(this.dir, 'coach-requests.json')
    const now = this.now()
    const hour = 60 * 60 * 1000
    const requests = fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, 'utf8')).filter((request) => request.at > now - hour)
      : []
    function check(window, limit, subject) {
      if (window.length < limit) return
      const seconds = Math.ceil((window[0].at + hour - now) / 1000)
      throw fault(`${subject} reached the hourly limit of ${limit} coach requests. Try again in ${seconds}s.`, 429)
    }
    check(requests.filter((request) => request.uid === ownerUid), 20, 'You')
    check(requests, 600, 'The studio')
    // Reserve on disk before provider I/O so simultaneous chats and controller restarts share the limits.
    requests.push({ uid: ownerUid, at: now })
    writeJson(file, requests)
  }

  async chat(a, body) {
    this.active(a)
    if (this.requests.has(a.id)) throw fault('Wait for the current reply.', 409)
    const existing = body.chatId && a.chats.find((c) => c.id === body.chatId)
    if (body.chatId && !existing) throw fault('Chat not found.', 404)
    const chat = existing || { id: randomUUID(), messages: [] }
    const controller = new AbortController()
    this.requests.set(a.id, controller)
    try {
      const reserve = this.hosted ? () => this.reserveCoachRequest(a.ownerUid) : undefined
      const content = await this.answer(a, body, chat.messages, controller.signal, this.vertex, reserve)
      this.active(a)
      chat.messages.push({ role: 'user', content: body.message.trim() }, { role: 'assistant', content })
      if (!existing) a.chats.push(chat)
      this.persist(a)
      return { chatId: chat.id, content }
    } finally {
      this.requests.delete(a.id)
    }
  }
}
