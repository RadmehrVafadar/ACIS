import { expect, test } from '@playwright/test'

test.use({
  ignoreHTTPSErrors: true,
  launchOptions: { args: ['--no-proxy-server', '--host-resolver-rules=MAP *.acis.test 127.0.0.1'] },
})

test('an invited visitor wakes the studio and returns to their bookmark after one Google sign-in', async ({ page }, info) => {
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
    await expect(page.getByRole('heading', { name: 'Practice library' })).toBeVisible()
    await expect(page).toHaveURL(bookmark)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Practice library' })).toBeVisible()
    expect(hosted.wakeRequests).toBe(1)
  } finally { await page.close(); await hosted.close() }
})
