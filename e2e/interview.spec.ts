import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

async function renderedReadme(page: Page) {
  await expect.poll(async () => {
    const visible = await Promise.all(page.frames().map(frame =>
      frame.getByRole('heading', { name: /Blog Platform .*Post Creation/i }).first().isVisible().catch(() => false),
    ))
    return visible.some(Boolean)
  }, { timeout: 45000, message: 'Candidate README text should be visible inside the editor preview' }).toBe(true)
}

async function openFileInEditor(page: Page, relative: string) {
  const name = path.basename(relative)
  const ide = page.frameLocator('iframe[title="Code editor"]')
  await ide.getByRole('tab', { selected:true }).first().click()
  await page.keyboard.press('Control+p')
  await ide.locator('.quick-input-widget input').fill(relative)
  await ide.locator('.quick-input-list .monaco-list-row').filter({ hasText: name }).first().click()
  return ide.locator('.monaco-editor[data-uri$="/' + name + '"]')
}

async function repairInEditor(page: Page, relative: string) {
  const file = readFileSync(path.resolve('problems/blog-django/workspace', relative), 'utf8').replaceAll(
    '\r\n',
    '\n',
  )
  const editor = await openFileInEditor(page, relative)
  await editor.locator('.view-line').first().click()
  await page.keyboard.press('Control+a')
  // Paste is a single editor operation. Typing multiline Python enables Monaco's newline auto-indent.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await editor.evaluate(async (_element, text) => navigator.clipboard.writeText(text), file)
  await page.keyboard.press('Control+v')
  await page.keyboard.press('Control+s')
}

test('protected Django grading tests stay read-only when saved and offer a debugger for each failure', async ({
  page, request,
}, info) => {
  const created = await request.post('/api/attempts', { data: { problemId: 'blog-django', seed: 0 } })
  expect(created.ok()).toBeTruthy()
  const { id } = await created.json()
  await page.goto('/?attempt=' + id)
  const begin = page.getByRole('button', { name: 'Begin', exact: true })
  await expect(begin).toBeEnabled({ timeout: 300000 })
  await begin.click()
  await renderedReadme(page)
  const testFile = 'backend/blog/tests/test_posts.py'
  const workspace = path.resolve('.acis', 'browser-test', process.env.ACIS_E2E_RUN!, 'attempts', id, 'workspace')
  const original = readFileSync(path.join(workspace, testFile), 'utf8')
  const editor = await openFileInEditor(page, testFile)
  const ide = page.frameLocator('iframe[title="Code editor"]')
  await expect(ide.getByText('Protected grading file', { exact: true })).toBeVisible()
  await editor.locator('.view-line').first().click()
  const assertionLine = original.split('\n').findIndex(line => line.trim() === 'assert response.status_code == 201') + 1
  expect(assertionLine).toBeGreaterThan(0)
  await page.keyboard.press('Control+g')
  await ide.locator('.quick-input-widget input').fill(':' + assertionLine)
  await page.keyboard.press('Enter')
  await page.keyboard.press('End')
  await page.keyboard.insertText(', response.content')
  await page.keyboard.press('Control+s')
  await page.getByRole('button', { name: 'Run Tests', exact: true }).click()
  await expect.poll(async () => (await (await request.get('/api/attempts/' + id)).json()).testStatus,
    { timeout: 90000 }).toBe('done')
  expect(readFileSync(path.join(workspace, testFile), 'utf8')).toBe(original)
  const failure = page.locator('details.test-case.failed').first()
  const nodeId = testFile + '::test_create_response_and_values'
  await expect(failure.locator('.terminal-command code')).toContainText(nodeId)
  await page.screenshot({ path: info.outputPath('debugger-command.png') })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await failure.getByRole('button', { name: /Copy debugger command/ }).click()
  const debuggerCommand = await page.evaluate(() => navigator.clipboard.readText())
  expect(debuggerCommand).toContain('--pdb')
  expect(debuggerCommand).toContain(nodeId)

  // The editor's explicit writable override can save a protected edit to the bind-mounted workspace.
  await page.getByRole('tab', { name: 'Editor', exact: true }).click()
  await ide.getByRole('tab', { name: 'test_posts.py' }).press('F1')
  const quickInput = ide.locator('.quick-input-widget input')
  await quickInput.fill('>File: Set Active Editor Writeable in Session')
  await ide.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'Set Active Editor Writeable in Session' }).first().click()
  await editor.getByRole('textbox', { name: 'test_posts.py' }).press('Control+End')
  await page.keyboard.insertText('# response.content')
  await page.keyboard.press('Control+s')
  await expect.poll(() => readFileSync(path.join(workspace, testFile), 'utf8')).toContain('# response.content')

  const git = (...args: string[]) => execFileSync('git', ['-C', workspace, '-c', 'core.autocrlf=false', ...args],
    { encoding: 'utf8', windowsHide: true })
  git('add', '--', testFile)
  git('-c', 'user.name=Learner', '-c', 'user.email=learner@localhost', 'commit', '-qm', 'Inspect the failed response')
  const appFile = 'backend/blog/views.py'
  const appEdit = readFileSync(path.join(workspace, appFile), 'utf8') + '\n# learner work\n'
  writeFileSync(path.join(workspace, appFile), appEdit)
  git('add', '--', appFile)
  await page.getByRole('button', { name: 'Run Tests', exact: true }).click()
  await expect(page.getByText('No tests ran. Protected files changed.', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('protected-file-recovery.png') })
  await page.getByRole('button', { name: 'Copy restore command for ' + testFile }).click()
  const restore = await page.evaluate(() => navigator.clipboard.readText())
  await page.getByRole('tab', { name: 'Editor', exact: true }).click()
  await ide.getByRole('tab', { name: /test_posts.py/ }).press('Control+Shift+Backquote')
  const terminal = ide.locator('.xterm-helper-textarea')
  await terminal.focus()
  await page.keyboard.insertText(restore)
  await page.keyboard.press('Enter')
  await expect.poll(() => readFileSync(path.join(workspace, testFile), 'utf8')).toBe(original)
  expect(git('show', ':' + testFile)).toBe(original)
  expect(git('show', ':' + appFile)).toBe(appEdit)
  expect(readFileSync(path.join(workspace, appFile), 'utf8')).toBe(appEdit)

  await page.keyboard.insertText("printf 'p response.status_code\\np response.content[:1]\\nq\\n' | " +
    debuggerCommand + ' > debugger-output.txt 2>&1')
  await page.keyboard.press('Enter')
  const debugLog = path.join(workspace, 'debugger-output.txt')
  await expect.poll(() => existsSync(debugLog) ? readFileSync(debugLog, 'utf8') : '',
    { timeout: 45000 }).toMatch(/collected 1 item[\s\S]*test_create_response_and_values[\s\S]*\(Pdb\) 500[\s\S]*\(Pdb\) b['"]/)
})

test('a Django learner reproduces the failure, repairs actual files in the IDE, and submits a persistent post', async ({
  page,
  request,
}, info) => {
  const created = await request.post('/api/attempts', { data: { problemId: 'blog-django', seed: 0 } })
  expect(created.ok()).toBeTruthy()
  const { id } = await created.json()
  await page.goto('/?attempt=' + id)
  const begin = page.getByRole('button', { name: 'Begin', exact: true })
  await expect(begin).toBeEnabled({ timeout: 300000 })
  await page.screenshot({ path: info.outputPath('ready.png') })
  await begin.click()
  const ide = page.frameLocator('iframe[title="Code editor"]')
  await expect(ide.getByRole('tab', { name: /preview.*readme|readme.*preview/i }).first()).toBeVisible({
    timeout: 90000,
  })
  await renderedReadme(page)
  await expect(ide.getByText('Build with agent mode', { exact: true })).toBeHidden()
  await page.screenshot({ path: info.outputPath('workbench.png') })
  await page.setViewportSize({ width: 824, height: 873 })
  await renderedReadme(page)
  await page.screenshot({ path: info.outputPath('workbench-narrow.png') })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Run Tests', exact: true }).click()
  await expect
    .poll(
      async () =>
        (await (await request.get('/api/attempts/' + id)).json()).grade?.cases.filter(
          (c: { passed: boolean }) => !c.passed,
        ).length,
      { timeout: 90000 },
    )
    .toBe(2)
  await expect(page.locator('details.test-case.failed')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Run Tests', exact: true })).toBeEnabled()
  await page.screenshot({ path: info.outputPath('failures.png') })
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  const blog = page.frameLocator('iframe[title="Application preview"]')
  await expect(blog.getByLabel('Email Address')).toBeVisible({ timeout: 120000 })
  await expect(page.getByRole('group', { name: 'Preview ports' }).getByRole('button').first()).toHaveText('Blog 8000')
  await page.screenshot({ path: info.outputPath('preview-startup.png') })
  await blog.getByLabel('Email Address').fill('john@example.com')
  await blog.getByLabel('Password').fill('password123')
  await blog.getByRole('button', { name: 'Sign In' }).click()
  await expect(blog.getByRole('heading', { name: 'Discover Stories' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('feed.png') })
  const myPosts = blog.getByRole('navigation', { name: 'Blog navigation' }).getByText('My Posts', { exact: true })
  await expect(myPosts).toBeVisible()
  await myPosts.click()
  await expect(blog.getByRole('heading', { name: 'My Posts', exact: true })).toBeVisible()
  await expect(blog.getByRole('heading', { name: 'Getting Started with React Hooks', exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('preview-navigation-embedded.png') })
  const device = page.getByLabel('Preview device')
  await device.selectOption('Custom')
  await page.getByLabel('Preview width').fill('740')
  await expect(myPosts).toBeVisible()
  await device.selectOption('Mobile')
  await expect(myPosts).toBeVisible()
  await expect.poll(() => blog.locator('html').evaluate(html => [window.innerWidth, html.scrollWidth <= html.clientWidth])).toEqual([375, true])
  await expect(blog.getByRole('button', { name: 'Logout', exact: true })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('preview-navigation-mobile.png') })
  await device.selectOption('Fit')
  await blog.getByRole('link', { name: 'Write', exact: true }).click()
  const title = 'Notes from a Django interview'
  await blog.getByLabel(/^Title/).fill(title)
  await blog.getByLabel(/^Content/).fill('A post that must be present after a fresh database read.')
  const rightTabs = page.getByRole('tablist', { name: 'Right pane' })
  const assistant = rightTabs.getByRole('tab', { name: 'AI Assistant' })
  const settledAssistantTab = () => expect.poll(() => assistant.evaluate(tab => {
    const indicator = tab.querySelector('.workspace-tab-indicator')
    if (!indicator) return false
    const underline = indicator.getBoundingClientRect()
    const button = tab.getBoundingClientRect()
    return Math.abs(underline.left - button.left) < 1 && Math.abs(underline.right - button.right) < 2
  })).toBe(true)
  const chat = page.getByRole('textbox', { name: 'Message the AI assistant' })
  await chat.fill('What should I inspect in the publish request?')
  await page.getByRole('tab', { name: 'Preview', exact: true }).dragTo(assistant)
  await expect(rightTabs.getByRole('tab', { name: 'Preview', selected: true })).toBeVisible()
  await renderedReadme(page)
  const divider = page.getByRole('separator', { name: 'Resize center and right panes' })
  for (let step = 0; step < 5; step++) await divider.press('ArrowLeft')
  await assistant.click()
  await expect(chat).toHaveValue('What should I inspect in the publish request?')
  await page.mouse.move(1, 1)
  await settledAssistantTab()
  await page.screenshot({ path: info.outputPath('workbench-docked.png') })
  for (const theme of ['light', 'dark']) {
    await page.getByRole('button', { name: 'Switch to ' + theme + ' theme' }).click()
    for (const motion of ['reduce', 'no-preference'] as const) {
      await page.emulateMedia({ reducedMotion: motion })
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
        if (width === 390) await page.getByLabel('Workspace view').selectOption('assistant')
        await expect(chat).toBeVisible()
        if (width === 1440) await settledAssistantTab()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await page.screenshot({ path: info.outputPath(`docked-${width}-${theme}-${motion}.png`) })
      }
    }
  }
  await rightTabs.getByRole('tab', { name: 'Preview' }).click()
  await expect(blog.getByLabel(/^Title/)).toHaveValue(title)
  await expect(blog.getByLabel(/^Content/)).toHaveValue('A post that must be present after a fresh database read.')
  await blog.getByRole('button', { name: 'Publish Post' }).click()
  await expect(blog.getByText('Failed to create post', { exact: true })).toBeVisible()
  await expect(blog.locator('input[name=title]')).toHaveValue(title)
  await page.screenshot({ path: info.outputPath('publish-failure.png') })
  // Learners can add exploratory tests without changing the protected two-case grade.
  const learnerWorkspace = path.resolve('.acis', 'browser-test', process.env.ACIS_E2E_RUN!, 'attempts', id, 'workspace')
  writeFileSync(path.join(learnerWorkspace, 'backend/blog/tests/test_learner_notes.py'),
    'def test_my_unfinished_idea():\n    assert False\n')
  await page.getByRole('tab', { name: 'Editor', exact: true }).click()
  await repairInEditor(page, 'backend/blog/views.py')
  await repairInEditor(page, 'backend/blog/serializers.py')
  await page.getByRole('button', { name: 'Run Tests', exact: true }).click()
  await expect
    .poll(
      async () =>
        (await (await request.get('/api/attempts/' + id)).json()).grade?.cases.filter(
          (c: { passed: boolean }) => c.passed,
        ).length,
      { timeout: 90000 },
    )
    .toBe(2)
  await expect(page.locator('details.test-case.failed')).toHaveCount(0)
  expect((await (await request.get('/api/attempts/' + id)).json()).grade.cases).toHaveLength(2)
  await page.getByRole('tab', { name: 'Preview', exact: true }).click()
  await blog.getByRole('button', { name: 'Publish Post' }).click()
  await expect(blog.getByRole('heading', { name: title })).toBeVisible()
  await page.getByRole('button', { name: 'Reload preview' }).click()
  await expect(blog.getByRole('heading', { name: title })).toBeVisible()
  await page.screenshot({ path: info.outputPath('my-posts.png') })
  await page.getByRole('button', { name: 'Save & Proceed' }).click()
  await expect(page.getByRole('button', { name: 'Submit Test', exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('active-dashboard.png') })
  await page.getByRole('button', { name: 'Submit Test', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm submission' }).click()
  await expect(page.getByRole('heading', { name: 'Interview complete' })).toBeVisible({ timeout: 120000 })
  await page.getByRole('button', { name: 'Code changes' }).click()
  await expect(page.locator('pre.diff')).toContainText('backend/blog/views.py')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Interview complete' })).toBeVisible()
})
