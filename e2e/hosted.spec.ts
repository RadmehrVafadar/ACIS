import { expect, test, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

test.use({
  ignoreHTTPSErrors: true,
  launchOptions: { args: ['--no-proxy-server', '--host-resolver-rules=MAP *.acis.test 127.0.0.1'] },
})

async function login(page: Page, origin: string, idToken: string) {
  await page.goto(origin)
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible()
  const status = await page.evaluate(async token => (await fetch('/api/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: token }),
  })).status, idToken)
  expect(status).toBe(200)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Practice library' })).toBeVisible()
}

async function begin(page: Page) {
  const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/attempts')
  await page.getByRole('button', { name: /Post Creation.*Django/i }).click()
  const response = await created
  expect(response.status()).toBe(201)
  const { id } = await response.json() as { id: string }
  const button = page.getByRole('button', { name: 'Begin', exact: true })
  await expect(button).toBeEnabled({ timeout: 240000 })
  await button.click()
  await expect(page.frameLocator('iframe[title="Code editor"]').getByRole('tab', {
    name: /preview.*readme|readme.*preview/i,
  }).first()).toBeVisible({ timeout: 90000 })
  return id
}

test('an unused hosted workspace releases its Docker resources and the learner can prepare again', async ({ page }) => {
  const { startHostedFixture } = await import(new URL('./hosted-fixture.mjs', import.meta.url).href)
  let offset = 0
  const hosted = await startHostedFixture(() => Date.now() + offset)
  try {
    await login(page, hosted.origin, 'alice')
    const exercise = page.getByRole('region', { name: 'Exercises' }).getByRole('button', { name: /Post Creation.*Django/i })
    await exercise.click()
    await expect(page.getByRole('button', { name: 'Begin', exact: true })).toBeEnabled({ timeout: 240000 })
    const url = page.url()
    const id = new URL(url).searchParams.get('attempt')
    const project = (await hosted.attempts.get(id, 'alice')).runtime.project
    const filter = 'label=com.docker.compose.project=' + project
    const resources = (command: string[]) => execFileSync('docker', [...command, '--filter', filter], { encoding: 'utf8' }).trim()
    expect(resources(['ps', '-aq'])).not.toBe('')
    expect(resources(['volume', 'ls', '-q'])).not.toBe('')
    await expect(page.getByText(/begin by/i)).toBeVisible()

    await page.goto(hosted.origin)
    await exercise.click()
    await expect(page.getByRole('alert')).toContainText(/unfinished attempt/i)
    offset += 15 * 60_000
    // Catalog requests do not run workspace cleanup. The controller must reclaim the slot on its own.
    await expect.poll(() => page.evaluate(async () => (await (await fetch('/api/catalog')).json()).attempts[0].status),
      { timeout: 60000 }).toBe('stopped')
    expect(resources(['ps', '-aq'])).toBe('')
    expect(resources(['volume', 'ls', '-q'])).toBe('')
    await page.goto(url)
    await expect(page.getByText(/released.*before.*interview.*started/i)).toBeVisible()
    await page.getByRole('button', { name: 'Replay this seed' }).click()
    await expect(page.getByRole('button', { name: 'Begin', exact: true })).toBeEnabled({ timeout: 240000 })
    expect(new URL(page.url()).searchParams.get('attempt')).not.toBe(id)
  } finally {
    await hosted.close()
  }
})

test('two invited learners open private HTTPS workbenches and reopen their own review', async ({ page, browser }) => {
  const { startHostedFixture } = await import(new URL('./hosted-fixture.mjs', import.meta.url).href)
  const hosted: { origin: string; invites: string; restart(): Promise<void>; close(): Promise<void> } = await startHostedFixture()
  const second = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } })
  try {
    const bob = await second.newPage()
    await Promise.all([login(page, hosted.origin, 'alice'), login(bob, hosted.origin, 'bob')])
    const editorLaunch = page.waitForResponse(r => new URL(r.url()).hostname.endsWith('-editor.work.acis.test') &&
      new URL(r.url()).pathname === '/__acis/connect' && r.request().method() === 'POST', { timeout: 300000 })
    const [aliceId, bobId, redeemed] = await Promise.all([begin(page), begin(bob), editorLaunch])
    expect(redeemed.status()).toBe(303)
    for (const [owner, id] of [[page, aliceId], [bob, bobId]] as const) {
      const visible = await owner.evaluate(async () => (await (await fetch('/api/catalog')).json()).attempts)
      expect(visible.map((a: { id: string }) => a.id)).toEqual([id])
    }
    expect(await bob.evaluate(async id => (await fetch('/api/attempts/' + id)).status, aliceId)).toBe(404)
    const other = await second.newPage()
    const editorOrigin = new URL(redeemed.url()).origin
    expect((await other.goto(editorOrigin))?.status()).toBe(401)
    expect(await other.evaluate(() => new Promise<boolean>(resolve => {
      const socket = new WebSocket('wss://' + location.host + '/')
      socket.onopen = () => { socket.close(); resolve(true) }
      socket.onerror = () => resolve(false)
    }))).toBe(false)
    await other.close()

    const replay = await page.context().newPage()
    await replay.goto(hosted.origin)
    const refused = replay.waitForResponse(r => r.url() === redeemed.url())
    await replay.evaluate(({ url, body }) => {
      const form = document.createElement('form'), input = document.createElement('input')
      form.method = 'post'; form.action = url
      input.name = 'ticket'; input.value = new URLSearchParams(body).get('ticket')!
      form.append(input); document.body.append(form); form.submit()
    }, { url: redeemed.url(), body: redeemed.request().postData()! })
    expect((await refused).status()).toBe(403)
    await replay.close()

    await page.getByRole('button', { name: 'Run', exact: true }).click()
    const preview = page.frameLocator('iframe[title="Application preview"]')
    await expect(preview.getByLabel('Email Address')).toBeVisible({ timeout: 120000 })
    await preview.getByLabel('Email Address').fill('john@example.com')
    await preview.getByLabel('Password').fill('password123')
    await preview.getByRole('button', { name: 'Sign In' }).click()
    await expect(preview.getByRole('heading', { name: 'Discover Stories' })).toBeVisible()
    expect(await preview.locator('html').evaluate(() => location.hostname)).toBe(aliceId + '-p8000.work.acis.test')
    await page.route('**/workspaces/p8080/*', route => route.fulfill({
      status: 404, json: { error: 'Workspace service unavailable.' },
    }), { times: 1 })
    await page.getByRole('button', { name: 'API 8080' }).click()
    await expect(preview.locator('body')).toContainText('Workspace service unavailable.')
    await page.getByRole('button', { name: 'Reload preview' }).click()
    await expect(preview.locator('body')).toContainText('Blog API is running.')
    expect(await preview.locator('html').evaluate(() => location.hostname)).toBe(aliceId + '-p8080.work.acis.test')
    await page.getByRole('button', { name: 'Run Tests', exact: true }).click()
    await expect(page.locator('details.test-case.failed')).toHaveCount(2, { timeout: 90000 })
    await page.getByRole('button', { name: 'Save & Proceed' }).click()
    await page.getByRole('button', { name: 'Submit Test', exact: true }).click()
    await page.getByRole('button', { name: 'Confirm submission' }).click()
    await expect(page.getByRole('heading', { name: 'Interview complete' })).toBeVisible({ timeout: 90000 })
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Interview complete' })).toBeVisible()

    writeFileSync(hosted.invites, 'alice@example.test\n')
    await expect(bob.getByRole('button', { name: 'Sign in with Google' })).toBeVisible()
    const revoked = await second.newPage()
    expect((await revoked.goto(editorOrigin.replace(aliceId, bobId)))?.status()).toBe(403)
    await page.goto(hosted.origin)
    await page.getByRole('button', { name: 'Help and settings' }).click()
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible()
    expect(await page.evaluate(async () => (await fetch('/api/catalog')).status)).toBe(401)

    await hosted.restart()
    await login(page, hosted.origin, 'alice')
    await page.goto(hosted.origin + '/?attempt=' + aliceId)
    await expect(page.getByRole('heading', { name: 'Interview complete' })).toBeVisible()
    await expect(page.locator('details.test-case.failed')).toHaveCount(2)
  } finally {
    await second.close()
    await hosted.close()
  }
})
