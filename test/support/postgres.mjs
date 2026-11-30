import { randomUUID } from 'node:crypto'
import { Client } from 'pg'

// Each suite owns a fresh schema, including when several suites share a test database.
export async function testDatabase() {
  const url = new URL(process.env.ACIS_TEST_DATABASE_URL)
  const admin = new Client({ connectionString: url.href })
  await admin.connect()
  const schema = 'acis_test_' + randomUUID().replaceAll('-', '')
  try {
    await admin.query('CREATE SCHEMA ' + schema)
    url.searchParams.set('options', '-csearch_path=' + schema)
  } catch (error) {
    await admin.end()
    throw error
  }
  return { url: url.href, async close() {
    try { await admin.query('DROP SCHEMA ' + schema + ' CASCADE') }
    finally { await admin.end() }
  } }
}
