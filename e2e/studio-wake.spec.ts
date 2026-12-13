import { expect, test } from '@playwright/test'

test.use({
  ignoreHTTPSErrors: true,
  launchOptions: { args: ['--no-proxy-server', '--host-resolver-rules=MAP *.acis.test 127.0.0.1'] },
})

test('signing in and filtering the cold library costs no VM boot until a learner opens a workspace window', async ({ context, page }) => {
  const { startHostedFixture } = await import(new URL('./hosted-fixture.mjs', import.meta.url).href)
  const studio = await startHostedFixture(Date.now, { sleeping: true, coldLibrary: true })
  try {
    await page.route('**/assets/google-identity-*.js', route => route.fulfill({
      contentType: 'application/javascript',
      body: "export default () => async () => 'alice';",
    }))
    await page.goto(studio.origin)
    await page.getByRole('button', { name: 'Sign in with Google' }).click()
    const search = page.getByRole('searchbox')
    await search.fill('billing')
    await expect(page.locator('.exercise-tile')).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Recent attempts' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Recent attempts' })).toHaveCount(0)
    expect(studio.wakeRequests).toBe(0)
    const selection = page.waitForRequest(request => request.url().endsWith('/api/wake'))
    const [workspace] = await Promise.all([
      page.waitForEvent('popup'),
      page.getByRole('button', { name: /Invoice Reconciliation/ }).click(),
    ])
    expect((await selection).postDataJSON().problemId).toBe('invoice-totals')
    await expect(workspace.getByRole('status')).toContainText('Starting the studio')
    await expect(workspace.getByRole('heading', { name: 'Preparing your workspace' })).toBeVisible()
    await expect.poll(() => studio.wakeRequests).toBe(1)
    await studio.restart()
    await expect(workspace).toHaveURL(/\?attempt=/, { timeout: 30000 })
    await expect(workspace.getByRole('heading', { name: 'Invoice Reconciliation' }).first()).toBeVisible()
    await expect(workspace.getByRole('button', { name: 'Begin', exact: true })).toBeEnabled({ timeout: 180000 })
    await expect(page.getByRole('heading', { name: 'Practice library' })).toBeVisible()
    expect(studio.wakeRequests).toBe(1)
  } finally { await context.close(); await studio.close() }
})

test('an invited visitor wakes the studio and opens their bookmark in a new window after one Google sign-in', async ({ context, page }, info) => {
  test.setTimeout(60000)
  const { startHostedFixture } = await import(new URL('./hosted-fixture.mjs', import.meta.url).href)
  const hosted = await startHostedFixture(Date.now, { sleeping: true })
  try {
    // Only the external Google popup is replaced. The gateway and controller verify both accounts.
    await page.route('**/assets/google-identity-*.js', route => route.fulfill({
      contentType: 'application/javascript',
      body: "const users = ['visitor', 'alice']; export default () => async () => users.shift();",
    }))
    const bookmark = hosted.origin + '/?from=bookmark#library'
    await page.clock.install()
    await page.goto(bookmark)
    const login = page.getByRole('button', { name: 'Sign in with Google' })
    await expect(login).toBeEnabled()
    expect(hosted.wakeRequests).toBe(0)
    await login.click()
    await expect(page.getByRole('alert')).toContainText('not on the studio invite list')
    expect(hosted.wakeRequests).toBe(0)
    await login.click()
    const starting = page.getByRole('status').filter({ hasText: 'Starting the studio…' })
    await expect(starting).toBeVisible()
    await expect.poll(() => hosted.wakeRequests).toBe(1)
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await expect(starting).toBeInViewport({ ratio: 1 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await page.screenshot({ path: info.outputPath('starting-' + width + '.png') })
    }
    const recheck = page.waitForResponse(r => new URL(r.url()).pathname === '/api/wake' && r.status() === 202)
    await page.clock.fastForward(16000)
    await recheck
    expect(hosted.wakeRequests).toBe(1)
    // Compute Engine has accepted the start. Only a healthy controller can complete the login.
    await hosted.restart()
    const openStudio = page.getByRole('link', { name: 'Open Studio' })
    await expect(openStudio).toBeVisible()
    const [workspace] = await Promise.all([page.waitForEvent('popup'), openStudio.click()])
    await expect(workspace.getByRole('heading', { name: 'Practice library' })).toBeVisible()
    await expect(workspace).toHaveURL(bookmark)
    await expect(page).toHaveURL(bookmark)
    await workspace.reload()
    await expect(workspace.getByRole('heading', { name: 'Practice library' })).toBeVisible()
    expect(hosted.wakeRequests).toBe(1)
  } finally { await context.close(); await hosted.close() }
})
