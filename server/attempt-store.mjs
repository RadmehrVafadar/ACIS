import fs from 'node:fs'
import { hostname } from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Attempts, attemptSummary, savedAttempts, studioFull } from './attempts.mjs'
import { data, fault, mkdir, writeJson } from './files.mjs'
import { loadPublishedPack } from './packs.mjs'

const markerName = '.acis-volume.json'
const schema = fs.readFileSync(new URL('./attempt-schema.sql', import.meta.url), 'utf8')
const unfinished = "summary->>'status' NOT IN ('review', 'stopped')"
const occupancy = `SELECT count(*) AS occupied FROM acis_attempts WHERE ${unfinished}`
const historyOrder = "(summary->>'createdAt')::bigint DESC, id"
const admissionLock = "SELECT pg_advisory_xact_lock(hashtext(current_schema() || '.acis.attempts'), 0)"
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const ended = a => a.status === 'review' || a.status === 'stopped'
const contentHash = json => createHash('sha256').update(json).digest('hex')
const storageUnavailable = cause => Object.assign(fault('Shared attempt storage is unavailable.', 503), { cause })

async function transaction(client, work) {
  await client.query('BEGIN')
  try {
    const result = await work()
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

function snapshot(a) {
  return { summary: attemptSummary(a), owner: a.ownerUid, revision: a.storageRevision ?? 0, json: JSON.stringify(a) }
}

async function writeRecord(client, workerId, { summary, owner, revision, json }) {
  const result = await client.query(
    `INSERT INTO acis_attempts (id, worker_id, owner_uid, summary, revision, content_hash, record)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE SET summary = excluded.summary, revision = excluded.revision,
       content_hash = excluded.content_hash, record = excluded.record
     WHERE acis_attempts.worker_id = excluded.worker_id AND acis_attempts.owner_uid = excluded.owner_uid
       AND acis_attempts.revision <= excluded.revision`,
    [summary.id, workerId, owner, JSON.stringify(summary), revision, contentHash(json), json])
  if (result.rowCount !== 1) throw new Error('Conflicting owner or newer stored state for attempt ' + summary.id)
}

async function bindVolume(client, workerId, dir) {
  const marker = path.join(dir, markerName)
  const { rows } = await client.query('SELECT volume_id FROM acis_workers WHERE id = $1', [workerId])
  if (!fs.existsSync(marker)) {
    if (rows.length) throw new Error('The retained attempt volume is missing. Attach the original disk.')
    writeJson(marker, { workerId, volumeId: randomUUID() })
  }
  const disk = JSON.parse(fs.readFileSync(marker, 'utf8'))
  if (disk.workerId !== workerId || !uuid.test(disk.volumeId) || (rows.length && rows[0].volume_id !== disk.volumeId))
    throw new Error('The mounted volume does not belong to this workspace host.')
  await client.query(`INSERT INTO acis_workers (id, volume_id, hostname) VALUES ($1, $2, $3)
    ON CONFLICT (id) DO UPDATE SET hostname = excluded.hostname`, [workerId, disk.volumeId, hostname()])
}

async function register(client, workerId, dir) {
  await client.query(admissionLock)
  await client.query(schema)
  const lock = await client.query("SELECT pg_try_advisory_lock(hashtext(current_schema() || '.acis.worker'), hashtext($1)) AS acquired", [workerId])
  if (!lock.rows[0].acquired) throw new Error('A controller is already running for workspace host ' + workerId)
  await bindVolume(client, workerId, dir)
}

async function recover(client, workerId, dir) {
  const { rows } = await client.query('SELECT id, owner_uid, revision, content_hash FROM acis_attempts WHERE worker_id = $1', [workerId])
  const records = new Map(rows.map(row => [row.id, row]))
  const changedFiles = [], active = []
  function check(a) {
    const folder = path.join(dir, a.id)
    if (a.workspace !== path.join(folder, 'workspace') || a.starter !== path.join(folder, 'starter'))
      throw new Error('Mount the retained attempt volume at its original absolute path for ' + a.id)
    if (!ended(a)) active.push(a)
  }
  for (const disk of savedAttempts(dir)) {
    if (disk.ownerUid == null) continue
    const stored = records.get(disk.id)
    if (stored && disk.ownerUid !== stored.owner_uid) throw new Error('Conflicting owners for ' + disk.id)
    if (stored && (disk.storageRevision ?? 0) < Number(stored.revision)) continue
    check(disk)
    // The disk journal is written before SQL. This also imports changes from an offline rollback.
    if (!stored || stored.content_hash !== contentHash(JSON.stringify(disk))) changedFiles.push(path.join(dir, disk.id, 'state.json'))
    records.delete(disk.id)
  }
  for (const id of records.keys()) {
    const { rows: [row] } = await client.query('SELECT record FROM acis_attempts WHERE id = $1 AND worker_id = $2', [id, workerId])
    check(row.record)
    writeJson(path.join(dir, id, 'state.json'), row.record)
  }
  if (changedFiles.length) await transaction(client, async () => {
    await client.query(admissionLock)
    for (const file of changedFiles) await writeRecord(client, workerId, snapshot(JSON.parse(fs.readFileSync(file, 'utf8'))))
    await client.query(`INSERT INTO acis_open_owners SELECT DISTINCT owner_uid FROM acis_attempts WHERE ${unfinished}
      ON CONFLICT DO NOTHING`)
    await client.query(`DELETE FROM acis_open_owners s WHERE NOT EXISTS
      (SELECT 1 FROM acis_attempts a WHERE a.owner_uid = s.owner_uid AND ${unfinished})`)
  })
  return active
}

export async function openAttempts(runtime, options = {}) {
  const dir = options.dir ?? path.join(data, 'attempts')
  if (!options.hosted) return new Attempts(runtime, options)
  if (!options.databaseUrl && !options.workerId) {
    if (fs.existsSync(path.join(dir, markerName))) throw new Error('This volume requires the configured shared attempt database.')
    return new Attempts(runtime, options)
  }
  if (!/^postgres(?:ql)?:\/\//.test(options.databaseUrl ?? '') || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(options.workerId ?? ''))
    throw new Error('Set ACIS_DATABASE_URL to a PostgreSQL URI and supply a stable ACIS_WORKER_ID.')
  mkdir(dir)
  const { Client } = await import('pg')
  const client = new Client({ connectionString: options.databaseUrl, connectionTimeoutMillis: 5000 })
  let serving = false, disconnected = false
  const lost = () => {
    if (disconnected) return
    disconnected = true
    if (serving) options.onDisconnect?.()
  }
  client.on('error', lost)
  client.on('end', lost)
  const disconnect = () => { serving = false; disconnected = true; return client.end() }
  try {
    await client.connect()
    await transaction(client, () => register(client, options.workerId, dir))
    const records = await recover(client, options.workerId, dir)
    const previous = records.map(a => JSON.stringify(a))
    const store = new DatabaseAttempts(runtime, { ...options, dir, records }, client, () => disconnected, disconnect)
    for (const [index, a] of records.entries()) {
      if (a.initializing) {
        delete a.initializing
        store.log(a, 'The controller stopped before the workspace was prepared.')
        await store.finish(a, 'unstarted')
      } else if (JSON.stringify(a) !== previous[index]) store.persist(a)
    }
    await store.flush()
    if (disconnected) throw new Error('Lost the shared attempt database session during recovery.')
    serving = true
    return store
  } catch (error) {
    await disconnect().catch(() => {})
    throw error
  }
}

class DatabaseAttempts extends Attempts {
  constructor(runtime, options, client, disconnected, disconnect) {
    super(runtime, options)
    this.client = client
    this.workerId = options.workerId
    this.disconnected = disconnected
    this.disconnect = disconnect
    this.tail = Promise.resolve()
    this.dirty = new Map()
    this.retryAt = 0
  }

  // A single session owns the host lock. Never interleave another request inside its transaction.
  runQuery(work) {
    const job = this.tail.then(async () => {
      if (this.disconnected()) throw storageUnavailable()
      try { return await work(this.client) }
      catch (error) { throw error.status ? error : storageUnavailable(error) }
    })
    this.tail = job.catch(() => {})
    return job
  }

  async create({ problemId = 'blog-django', seed } = {}, ownerUid) {
    const owner = this.owner(ownerUid)
    const pack = loadPublishedPack(problemId)
    await this.flush()
    const attempt = await this.runQuery(client => transaction(client, async () => {
      await client.query(admissionLock)
      const reserved = await client.query('INSERT INTO acis_open_owners VALUES ($1) ON CONFLICT DO NOTHING', [owner])
      if (!reserved.rowCount) throw fault('You already have an unfinished attempt. Open it from Recent attempts.', 409)
      const counts = await client.query(`SELECT
        (SELECT count(*) FROM acis_attempts WHERE ${unfinished}) AS occupied,
        (SELECT count(*) FROM acis_attempts WHERE owner_uid = $1 AND summary->>'problemId' = $2) AS played`, [owner, problemId])
      if (Number(counts.rows[0].occupied) >= this.maxWorkbenches) throw studioFull()
      const a = this.newAttempt(pack, seed ?? counts.rows[0].played, owner)
      a.initializing = true
      await writeRecord(client, this.workerId, snapshot(a))
      return a
    }))
    // Keep starter copying and Docker outside the studio-wide admission lock.
    this.items.set(attempt.id, attempt)
    try {
      this.writeStarter(attempt, pack)
    } catch (error) {
      delete attempt.initializing
      this.log(attempt, error.message)
      await this.finish(attempt, 'unstarted')
      await this.flush()
      throw error
    }
    delete attempt.initializing
    this.prepare(attempt, pack)
    await this.flush()
    return attempt
  }

  async catalog(ownerUid) {
    const owner = this.owner(ownerUid)
    await this.flush()
    // Keep the capacity row even for a learner with no history.
    const { rows } = await this.runQuery(client => client.query(
      `SELECT capacity.occupied, summary FROM (${occupancy}) capacity
       LEFT JOIN acis_attempts ON owner_uid = $1
       ORDER BY ${historyOrder}`, [owner]))
    return {
      availableWorkbenches: Math.max(0, this.maxWorkbenches - Number(rows[0].occupied)),
      attempts: rows[0].summary === null ? [] : rows.map(row => row.summary),
    }
  }

  async availableWorkbenches() {
    await this.flush()
    const { rows } = await this.runQuery(client => client.query(occupancy))
    return Math.max(0, this.maxWorkbenches - Number(rows[0].occupied))
  }

  async list(ownerUid) {
    const owner = this.owner(ownerUid)
    await this.flush()
    const { rows } = await this.runQuery(client => client.query(
      `SELECT summary FROM acis_attempts WHERE owner_uid = $1 ORDER BY ${historyOrder}`, [owner]))
    return rows.map(r => r.summary)
  }

  async get(id, ownerUid) {
    if (this.disconnected()) throw storageUnavailable()
    const owner = this.owner(ownerUid)
    if (!uuid.test(id)) throw fault('Attempt not found.', 404)
    id = id.toLowerCase()
    if (this.items.has(id)) return super.get(id, owner)
    const { rows } = await this.runQuery(client => client.query(
      'SELECT record FROM acis_attempts WHERE id = $1 AND owner_uid = $2', [id, owner]))
    if (!rows.length) throw fault('Attempt not found.', 404)
    if (!ended(rows[0].record)) throw fault('This live workspace is assigned to another studio host.', 409)
    return rows[0].record
  }

  persist(a) {
    if (this.disconnected()) throw storageUnavailable()
    a.storageRevision = (a.storageRevision ?? 0) + 1
    super.persist(a)
    this.dirty.set(a.id, snapshot(a))
    this.syncBackground()
  }

  syncBackground() {
    if (!this.dirty.size || this.pending || Date.now() < this.retryAt) return
    this.flush().catch(error => {
      this.retryAt = Date.now() + 5000
      console.error('Could not sync the attempt journal: ' + (error.cause?.message || error.message))
    })
  }

  async flush() {
    while (this.dirty.size) {
      this.pending ??= this.runQuery(client => transaction(client, async () => {
        const batch = [...this.dirty.values()]
        if (batch.some(row => ended(row.summary))) await client.query(admissionLock)
        for (const row of batch) {
          await writeRecord(client, this.workerId, row)
          if (ended(row.summary)) await client.query(`DELETE FROM acis_open_owners WHERE owner_uid = $1 AND NOT EXISTS
            (SELECT 1 FROM acis_attempts WHERE owner_uid = $1 AND ${unfinished})`, [row.owner])
        }
        return batch
      })).then(batch => {
        for (const row of batch) {
          const { id } = row.summary
          if (this.dirty.get(id) !== row) continue
          this.dirty.delete(id)
          const a = this.items.get(id)
          if (a && ended(a)) {
            this.items.delete(id)
            this.leases.delete(id)
          }
        }
      }).finally(() => { this.pending = null })
      await this.pending
    }
  }

  tick() {
    if (this.disconnected()) return
    super.tick()
    this.syncBackground()
  }

  async closeStorage() {
    try { await this.flush(); await this.tail }
    finally { await this.disconnect() }
  }
}
